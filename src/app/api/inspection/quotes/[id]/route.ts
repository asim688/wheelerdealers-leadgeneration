import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCustomerId } from "@/lib/auth";
import { rateLimitRequest } from "@/lib/rateLimit";
import { isStripeConfigured } from "@/lib/payments";
import { isTamaraConfigured } from "@/lib/tamara";
import { QUOTE_PAYMENT_HOLD_MINUTES, QUOTE_WINDOW_MINUTES, awardPaidQuote, notifyCompaniesQuoteRequest } from "@/lib/inspectionQuotes";

export const runtime = "nodejs";

async function loadOwnJob(req: NextRequest, id: string) {
  const customerId = getCustomerId(req);
  if (!customerId) return { error: NextResponse.json({ error: "Please sign in to see your quotes.", loginRequired: true }, { status: 401 }) };
  const job = await prisma.inspectionJob.findFirst({ where: { id, customerId, pricingMode: "quotes" } });
  if (!job) return { error: NextResponse.json({ error: "Quote request not found." }, { status: 404 }) };
  return { job };
}

/** GET /api/inspection/quotes/[id] — the customer's quote request and the quotes received. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await loadOwnJob(req, id);
  if ("error" in r) return r.error;
  const job = r.job;
  const now = new Date();

  const quotes = await prisma.inspectionQuote.findMany({
    where: { jobId: job.id, status: { in: ["active", "accepted"] } },
    orderBy: { priceFils: "asc" },
    include: { company: { select: { name: true, pocMobile: true, phone: true, _count: { select: { jobs: { where: { status: "completed" } } } } } } },
  });
  const paymentStarted = job.status === "payment_pending" && !!job.paymentRef;
  const holdUntil = job.pendingSince ? new Date(job.pendingSince.getTime() + QUOTE_PAYMENT_HOLD_MINUTES * 60_000) : null;

  return NextResponse.json({
    job: {
      id: job.id,
      jobCode: job.jobCode,
      status: job.status,
      vehicle: [job.year, job.make, job.model].filter(Boolean).join(" ") || "Vehicle",
      address: [job.address, job.city, job.emirate].filter(Boolean).join(", "),
      preferredAt: job.scheduledAt?.toISOString() ?? null,
      notes: job.notes,
      createdAt: job.createdAt.toISOString(),
      quotesCloseAt: job.quotesCloseAt?.toISOString() ?? null,
      quotesOpen: job.status === "quoting" && !!job.quotesCloseAt && job.quotesCloseAt > now,
      pendingQuoteId: job.pendingQuoteId,
      acceptedQuoteId: job.acceptedQuoteId,
      fee: job.fee,
      paid: job.paymentStatus === "paid",
      canSwitch: job.status === "payment_pending" && (!paymentStarted || !holdUntil || holdUntil <= now),
      payUrl: job.status === "payment_pending" ? `/inspection/pay/${job.id}` : null,
    },
    quotes: quotes.map((q) => ({
      id: q.id,
      company: q.company.name,
      completedJobs: q.company._count.jobs,
      priceAed: q.priceFils / 100,
      arriveAt: q.arriveAt.toISOString(),
      checkPoints: q.checkPoints,
      note: q.note,
      status: q.status,
      expired: q.arriveAt <= now,
      // The company's phone is shared only once the customer has paid for its quote.
      phone: q.status === "accepted" ? q.company.pocMobile || q.company.phone : null,
    })),
  });
}

/**
 * POST /api/inspection/quotes/[id]
 *   { action: "accept", quoteId }  choose a quote → pay (or awarded at once when no gateway is configured)
 *   { action: "back" }             back to the quotes list (not while a recent checkout is still open)
 *   { action: "reopen" }           ask partners again for another window
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const rl = rateLimitRequest(req, "inspection-quotes", 30, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 });
  const { id } = await params;
  const r = await loadOwnJob(req, id);
  if ("error" in r) return r.error;
  const job = r.job;
  const now = new Date();

  let body: { action?: string; quoteId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const holdActive = job.status === "payment_pending" && !!job.paymentRef && !!job.pendingSince && job.pendingSince.getTime() + QUOTE_PAYMENT_HOLD_MINUTES * 60_000 > now.getTime();

  if (body.action === "accept") {
    if (!["quoting", "payment_pending"].includes(job.status)) return NextResponse.json({ error: "This request is no longer open." }, { status: 409 });
    if (holdActive && job.pendingQuoteId !== body.quoteId) {
      return NextResponse.json({ error: "You already started paying for another quote. Finish that payment, or try again in a few minutes." }, { status: 409 });
    }
    const quote = await prisma.inspectionQuote.findFirst({ where: { id: String(body.quoteId ?? ""), jobId: job.id, status: "active" } });
    if (!quote) return NextResponse.json({ error: "This quote is no longer available." }, { status: 404 });
    if (quote.arriveAt <= now) return NextResponse.json({ error: "This quote's arrival time has passed. Please choose another quote or ask again." }, { status: 409 });

    const samePending = job.pendingQuoteId === quote.id;
    const moved = await prisma.inspectionJob.updateMany({
      where: { id: job.id, status: { in: ["quoting", "payment_pending"] } },
      data: {
        status: "payment_pending",
        fee: Math.round(quote.priceFils / 100),
        pendingQuoteId: quote.id,
        // Keep an in-flight checkout when the customer re-opens the same quote.
        ...(samePending ? {} : { pendingSince: now, paymentRef: null, paymentProvider: null }),
      },
    });
    if (moved.count === 0) return NextResponse.json({ error: "This request changed — please refresh." }, { status: 409 });

    if (!isStripeConfigured() && !isTamaraConfigured()) {
      // No gateway (dev / pre-launch): treat as paid and award straight away.
      const ok = await awardPaidQuote(job.id, undefined, "dev-auto");
      return NextResponse.json({ ok, awarded: ok });
    }
    return NextResponse.json({ ok: true, payUrl: `/inspection/pay/${job.id}` });
  }

  if (body.action === "back") {
    if (job.status !== "payment_pending") return NextResponse.json({ ok: true });
    if (holdActive) return NextResponse.json({ error: "A payment you started is still open. Finish it, or try again in a few minutes." }, { status: 409 });
    await prisma.inspectionJob.updateMany({
      where: { id: job.id, status: "payment_pending", paymentStatus: "pending" },
      data: { status: "quoting", fee: null, pendingQuoteId: null, pendingSince: null, paymentRef: null, paymentProvider: null },
    });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "reopen") {
    if (job.status !== "quoting") return NextResponse.json({ error: "This request is no longer open." }, { status: 409 });
    if (job.quotesCloseAt && job.quotesCloseAt > now) return NextResponse.json({ error: "Quotes are still open." }, { status: 409 });
    const fresh = await prisma.inspectionJob.update({ where: { id: job.id }, data: { quotesCloseAt: new Date(now.getTime() + QUOTE_WINDOW_MINUTES * 60_000) } });
    await notifyCompaniesQuoteRequest(fresh).catch((e) => console.error("quotes: notify companies failed", e));
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
