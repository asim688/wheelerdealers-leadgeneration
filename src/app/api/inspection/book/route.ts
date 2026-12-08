import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimitRequest } from "@/lib/rateLimit";
import {
  INSPECTION_CURRENCY,
  getInspectionPricing,
  getJobOpenHours,
  generateJobCode,
  getBaseUrl,
  sendBookingNotifications,
  notifyCompaniesNewJob,
} from "@/lib/inspection";
import { isStripeConfigured } from "@/lib/payments";
import { getCustomerId } from "@/lib/auth";
import { normaliseEmail } from "@/lib/contactValidation";
import { normaliseMobile } from "@/lib/phone";
import type { InspectionBookingInput, InspectionBookingResult } from "@/lib/types";
import { ensureJobPayment } from "@/lib/ledger";
import { isTamaraConfigured } from "@/lib/tamara";
import { bookingInstant, validateBookingTime } from "@/lib/bookingTime";
import { emailInvoice } from "@/lib/invoice";
import { QUOTE_WINDOW_MINUTES, notifyCompaniesQuoteRequest } from "@/lib/inspectionQuotes";

// Prisma requires the Node.js runtime (not Edge).
export const runtime = "nodejs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * POST /api/inspection/book
 * ---------------------------------------------------------------------------
 * Creates a vehicle inspection job from the public 6-step booking wizard.
 * Marketplace flow: the job starts as "payment_pending"; when Stripe is
 * configured the customer is redirected to hosted Checkout and the webhook
 * marks it paid → "available". Without Stripe (dev / pre-launch) payment is
 * auto-approved and the job goes straight to the marketplace pool.
 */
export async function POST(req: NextRequest) {
  const rl = rateLimitRequest(req, "inspection-book", 15, 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down and try again shortly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  let body: Partial<InspectionBookingInput>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const customerName = clean(body.customerName);
  const customerMobile = clean(body.customerMobile);
  const customerEmail = clean(body.customerEmail);
  const address = clean(body.address);

  // Validate the required fields (customer + location).
  const missing: string[] = [];
  if (!customerName) missing.push("customerName");
  if (!customerMobile) missing.push("customerMobile");
  if (!customerEmail || !EMAIL_RE.test(customerEmail)) missing.push("customerEmail");
  if (!address) missing.push("address");
  if (missing.length) {
    return NextResponse.json(
      { error: `Missing or invalid: ${missing.join(", ")}` },
      { status: 400 },
    );
  }

  // Date + time are required and must be 08:00–20:00 Dubai time, not already past.
  const timing = validateBookingTime(clean(body.date) ?? "", clean(body.slot) ?? "");
  if (!timing.ok) return NextResponse.json({ error: timing.error }, { status: 400 });
  const scheduledAt = bookingInstant(clean(body.date)!, timing.minutes);
  const scheduledSlot = timing.label;

  // Customer login gate: booking requires an authenticated customer session
  // (mobile OTP). Can be disabled with REQUIRE_CUSTOMER_LOGIN=false for dev.
  const customerId = getCustomerId(req);
  const loginRequired = process.env.REQUIRE_CUSTOMER_LOGIN !== "false";
  if (loginRequired && !customerId) {
    return NextResponse.json(
      { error: "Please sign in with your mobile number before booking.", loginRequired: true },
      { status: 401 },
    );
  }

  // Both contact details on the booking must be verified: the mobile is the
  // one the customer signed in with (OTP) and the email was verified by code.
  let bookingMobile = customerMobile!;
  let bookingEmail = customerEmail!.toLowerCase();
  if (customerId) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { mobile: true, email: true, emailVerifiedAt: true },
    });
    if (!customer) {
      return NextResponse.json(
        { error: "Please sign in with your mobile number before booking.", loginRequired: true },
        { status: 401 },
      );
    }
    if (normaliseMobile(customerMobile!) !== customer.mobile) {
      return NextResponse.json(
        { error: "Please verify this mobile number before booking.", loginRequired: true },
        { status: 401 },
      );
    }
    const email = normaliseEmail(customerEmail);
    if (!email || customer.email !== email || !customer.emailVerifiedAt) {
      return NextResponse.json(
        { error: "Please verify your email address before booking.", emailVerificationRequired: true, email: email ?? customerEmail },
        { status: 403 },
      );
    }
    bookingMobile = customer.mobile;
    bookingEmail = email;
  }

  const wantsQuotes = body.pricingMode === "quotes";

  try {
    const jobCode = await generateJobCode();
    const { customerPrice } = await getInspectionPricing();
    const job = await prisma.inspectionJob.create({
      data: {
        jobCode,
        status: wantsQuotes ? "quoting" : "payment_pending",
        pricingMode: wantsQuotes ? "quotes" : "fixed",
        quotesCloseAt: wantsQuotes ? new Date(Date.now() + QUOTE_WINDOW_MINUTES * 60_000) : null,
        customerName: customerName!,
        customerMobile: bookingMobile,
        customerEmail: bookingEmail,
        vin: clean(body.vin) || null,
        make: clean(body.make) || null,
        model: clean(body.model) || null,
        year: toYear(body.year),
        bodyClass: clean(body.bodyClass) || null,
        trim: clean(body.trim) || null,
        transmission: clean(body.transmission) || null,
        fuelType: clean(body.fuelType) || null,
        notes: clean(body.notes) || null,
        address: address!,
        city: clean(body.city) || null,
        emirate: clean(body.emirate) || null,
        lat: toNum(body.lat),
        lng: toNum(body.lng),
        scheduledAt,
        scheduledSlot,
        fee: wantsQuotes ? null : customerPrice,
        currency: INSPECTION_CURRENCY,
        customerId: customerId ?? null,
      },
    });

    // "Get quotes": no payment yet — partner companies are asked to quote.
    if (wantsQuotes) {
      await notifyCompaniesQuoteRequest(job).catch((e) => console.error("quotes: notify companies failed", e));
      const quotesResult: InspectionBookingResult = {
        ok: true,
        jobId: job.id,
        jobCode: job.jobCode,
        fee: 0,
        currency: job.currency,
        scheduledAt: job.scheduledAt ? job.scheduledAt.toISOString() : null,
        scheduledSlot: job.scheduledSlot,
        payUrl: null,
        quotesUrl: `/inspection/quotes/${job.id}`,
      };
      return NextResponse.json(quotesResult);
    }

    // --- Payment: when any gateway is configured, send the customer to our payment
    // page (card via Stripe, or instalments via Tamara). Dev auto-approval otherwise.
    let payUrl: string | null = null;
    if (isStripeConfigured() || isTamaraConfigured()) {
      payUrl = `${getBaseUrl()}/inspection/pay/${job.id}`;
    }
    if (!payUrl) {
      // No gateway configured (or session failed): auto-approve so the
      // marketplace flow keeps working, and release the job to companies.
      const openHours = await getJobOpenHours();
      await prisma.inspectionJob.update({
        where: { id: job.id },
        data: {
          status: "available",
          paymentStatus: "paid",
          paymentProvider: "dev-auto",
          paidAt: new Date(),
          expiresAt: new Date(Date.now() + openHours * 3_600_000),
        },
      });
      await ensureJobPayment(job.id).catch((e) => console.error("ledger: ensureJobPayment failed", e));
      await Promise.allSettled([
        sendBookingNotifications(job),
        notifyCompaniesNewJob(job),
        emailInvoice(job.id),
      ]);
    }

    const result: InspectionBookingResult = {
      ok: true,
      jobId: job.id,
      jobCode: job.jobCode,
      fee: job.fee ?? customerPrice,
      currency: job.currency,
      scheduledAt: job.scheduledAt ? job.scheduledAt.toISOString() : null,
      scheduledSlot: job.scheduledSlot,
      payUrl,
    };
    return NextResponse.json(result);
  } catch (err) {
    console.error("Failed to create inspection booking:", err);
    return NextResponse.json(
      { error: "Could not create your booking. Please try again." },
      { status: 500 },
    );
  }
}

function clean(v?: unknown): string | undefined {
  const s = (v ?? "").toString().trim();
  return s.length ? s : undefined;
}

function toYear(v: unknown): number | null {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1900 || n > 2100) return null;
  return n;
}

function toNum(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

