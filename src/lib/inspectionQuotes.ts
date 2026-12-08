import { prisma } from "@/lib/prisma";
import { getBaseUrl, sendEmail, sendSms } from "@/lib/inspection";
import { companyPayoutGaps } from "@/lib/companyCompliance";
import { ensureJobPayment, getActiveAgreement, snapshotCommission } from "@/lib/ledger";
import { computeSplit, type CommissionSetting } from "@/lib/commission";
import { emailInvoice } from "@/lib/invoice";

/**
 * Inspection quotes ("Get quotes" / reverse bidding): the customer posts the
 * inspection requirement, partner companies send a quote (price incl. VAT,
 * arrival time, number of check points, note), the customer picks one and
 * pays, and the job goes straight to the winning company.
 */

export const QUOTE_WINDOW_MINUTES = 60;
/** After starting a checkout the customer must finish (or wait this long) before switching quote. */
export const QUOTE_PAYMENT_HOLD_MINUTES = 35;
export const QUOTE_MIN_AED = 50;
export const QUOTE_MAX_AED = 5000;

const EMIRATES = ["Dubai", "Abu Dhabi", "Sharjah", "Ajman", "Ras Al Khaimah", "Fujairah", "Umm Al Quwain"];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** Emirates a company covers, from its free-text "areas" field; empty = all emirates. */
export function companyEmirates(areas: string | null | undefined): string[] {
  const parts = (areas ?? "").split(",").map((a) => norm(a)).filter(Boolean);
  return EMIRATES.filter((e) => parts.some((p) => p.includes(norm(e)) || norm(e).includes(p)));
}

export function coversEmirate(areas: string | null | undefined, emirate: string | null | undefined): boolean {
  const list = companyEmirates(areas);
  if (!list.length || !emirate) return true;
  return list.some((e) => norm(e) === norm(emirate));
}

/** Why a company may (not) send quotes. */
export async function quoteEligibility(companyId: string): Promise<
  | { ok: true; company: { id: string; name: string; areas: string | null } }
  | { ok: false; status: number; error: string; code: string }
> {
  const company = await prisma.inspectionCompany.findUnique({
    where: { id: companyId },
    select: { id: true, name: true, areas: true, active: true, approvalStatus: true, partnerType: true },
  });
  if (!company || !company.active || company.approvalStatus !== "approved" || company.partnerType !== "inspection") {
    return { ok: false, status: 403, error: "Your company is not approved to send inspection quotes.", code: "not_approved" };
  }
  const gaps = await companyPayoutGaps(company.id);
  if (!gaps || gaps.length > 0) {
    return { ok: false, status: 403, error: "Add your bank details and Bank IBAN Letter (Payout details on your dashboard) before sending quotes.", code: "payout_incomplete" };
  }
  if (!(await getActiveAgreement(company.id))) {
    return { ok: false, status: 403, error: "Wheeler Dealers has not set your commission yet. Please contact us so we can activate your account for jobs.", code: "commission_missing" };
  }
  return { ok: true, company: { id: company.id, name: company.name, areas: company.areas } };
}

/** Prisma filter for requests that are open for quotes right now. */
export const openQuoteRequestWhere = (now = new Date()) => ({
  pricingMode: "quotes",
  status: "quoting",
  quotesCloseAt: { gt: now },
});

const vehicleOf = (j: { year: number | null; make: string | null; model: string | null }) =>
  [j.year, j.make, j.model].filter(Boolean).join(" ") || "Vehicle";

/** Tells eligible partner companies (in the right emirate) that a customer wants quotes. */
export async function notifyCompaniesQuoteRequest(job: {
  jobCode: string;
  make: string | null;
  model: string | null;
  year: number | null;
  city: string | null;
  emirate: string | null;
  scheduledAt: Date | null;
  scheduledSlot: string | null;
}): Promise<void> {
  const companies = await prisma.inspectionCompany.findMany({
    where: { active: true, approvalStatus: "approved", partnerType: "inspection" },
    select: { email: true, phone: true, pocMobile: true, pocEmail: true, areas: true },
  });
  const targets = companies.filter((c) => coversEmirate(c.areas, job.emirate));
  if (!targets.length) return;
  const vehicle = vehicleOf(job);
  const location = [job.city, job.emirate].filter(Boolean).join(", ") || "UAE";
  const when = job.scheduledAt ? `${job.scheduledAt.toDateString()} ${job.scheduledSlot ?? ""}`.trim() : "flexible";
  const url = `${getBaseUrl()}/company`;
  const line = `💬 New quote request on The Wheeler Dealers — ${vehicle} in ${location}, preferred ${when}. Send your price, arrival time and check points within ${QUOTE_WINDOW_MINUTES} minutes: ${url}`;
  const html = `<p>A customer is asking for inspection quotes on The Wheeler Dealers.</p>
<ul><li><b>Vehicle:</b> ${esc(vehicle)}</li><li><b>Location:</b> ${esc(location)}</li><li><b>Preferred time:</b> ${esc(when)}</li></ul>
<p><a href="${url}">Open your dashboard → Quote requests</a> and send your price (incl. VAT), arrival time and number of check points. Quotes are open for ${QUOTE_WINDOW_MINUTES} minutes.</p>
<p>— The Wheeler Dealers</p>`;
  await Promise.allSettled(
    targets.flatMap((c) => {
      const mobile = c.pocMobile || c.phone;
      return [sendEmail(c.pocEmail || c.email, `New quote request — ${vehicle} (${location})`, html), ...(mobile ? [sendSms(mobile, line, true)] : [])];
    }),
  );
}

/** First quote on a request: let the customer know offers are coming in. */
export async function notifyCustomerQuotes(job: { id: string; jobCode: string; customerName: string; customerEmail: string; customerMobile: string }) {
  const url = `${getBaseUrl()}/inspection/quotes/${job.id}`;
  const line = `Hi ${job.customerName}, inspection companies are sending quotes for ${job.jobCode}. Compare price, arrival time and check points: ${url}`;
  await Promise.allSettled([
    sendEmail(job.customerEmail, `You have inspection quotes — ${job.jobCode}`, `<p>Hi ${esc(job.customerName)},</p><p>Inspection companies are sending quotes for your request <b>${esc(job.jobCode)}</b>.</p><p><a href="${url}">Compare the quotes and choose one</a>.</p><p>— The Wheeler Dealers</p>`),
    sendSms(job.customerMobile, line),
  ]);
}

/**
 * The customer has paid for the chosen quote: assign the job to that company.
 * Atomic (status + pendingQuoteId guard), so the webhook and the return page can
 * both call it. A payment for an older checkout (paymentRef mismatch) is not
 * awarded — Admin is told so it can be refunded.
 */
export async function awardPaidQuote(jobId: string, paymentRef: string | undefined, provider: "stripe" | "tamara" | "dev-auto"): Promise<boolean> {
  const job = await prisma.inspectionJob.findUnique({ where: { id: jobId } });
  if (!job || job.pricingMode !== "quotes" || !job.pendingQuoteId) return false;
  if (paymentRef && job.paymentRef && paymentRef !== job.paymentRef) {
    console.error(`quotes: stale payment ${paymentRef} for ${job.jobCode} (current ${job.paymentRef}) — not awarded`);
    await sendEmail(
      process.env.ADMIN_EMAIL || "admin@thewheelerdealers.com",
      `Refund check — old payment received for ${job.jobCode}`,
      `<p>A payment (${esc(paymentRef)}, ${provider}) arrived for an older checkout of ${esc(job.jobCode)} after the customer switched quote. Please check and refund it.</p>`,
    ).catch(() => undefined);
    return false;
  }
  const quote = await prisma.inspectionQuote.findUnique({ where: { id: job.pendingQuoteId }, include: { company: { select: { id: true, name: true, email: true, pocEmail: true, pocMobile: true, phone: true } } } });
  if (!quote) return false;

  const now = new Date();
  // The amount actually charged was fixed when the customer chose the quote.
  const fee = job.fee ?? Math.round(quote.priceFils / 100);
  const agreement = await getActiveAgreement(quote.companyId);
  const split = agreement ? computeSplit(fee * 100, { type: agreement.type as CommissionSetting["type"], value: agreement.value }) : null;
  const partnerPayout = split && split.ok ? Math.round(split.split.partnerFils / 100) : null;

  const moved = await prisma.inspectionJob.updateMany({
    where: { id: jobId, status: "payment_pending", pendingQuoteId: quote.id },
    data: {
      status: "accepted",
      fee,
      paymentStatus: "paid",
      paymentProvider: provider,
      paymentRef: paymentRef ?? undefined,
      paidAt: now,
      acceptedByCompanyId: quote.companyId,
      acceptedAt: now,
      acceptedQuoteId: quote.id,
      pendingQuoteId: null,
      pendingSince: null,
      partnerPayout,
      scheduledAt: quote.arriveAt,
      scheduledSlot: dubaiTime(quote.arriveAt),
      expiresAt: null,
    },
  });
  if (moved.count === 0) {
    const now2 = await prisma.inspectionJob.findUnique({ where: { id: jobId }, select: { status: true } });
    if (now2?.status === "cancelled" && paymentRef) {
      await sendEmail(
        process.env.ADMIN_EMAIL || "admin@thewheelerdealers.com",
        `Refund check — payment after cancellation for ${job.jobCode}`,
        `<p>A payment (${esc(paymentRef)}, ${provider}) arrived for ${esc(job.jobCode)} after the customer cancelled. Please check and refund it.</p>`,
      ).catch(() => undefined);
    }
    return false;
  }

  await prisma.$transaction([
    prisma.inspectionQuote.update({ where: { id: quote.id }, data: { status: "accepted" } }),
    prisma.inspectionQuote.updateMany({ where: { jobId, id: { not: quote.id }, status: "active" }, data: { status: "rejected" } }),
  ]);
  await ensureJobPayment(jobId).catch((e) => console.error("ledger: ensureJobPayment failed", e));
  const snap = await snapshotCommission(jobId, quote.companyId).catch((e) => ({ ok: false as const, error: String(e) }));
  if (!snap.ok) console.error(`quotes: commission snapshot failed for ${job.jobCode}: ${snap.error}`);

  const vehicle = vehicleOf(job);
  const when = `${dubaiDate(quote.arriveAt)} ${dubaiTime(quote.arriveAt)}`;
  const where = [job.address, job.city, job.emirate].filter(Boolean).join(", ");
  const dash = `${getBaseUrl()}/company`;
  const c = quote.company;
  const companyLine = `✅ Your quote was accepted — ${job.jobCode}: ${vehicle}, ${where}. Be there ${when}. Assign an inspector: ${dash}`;
  const customerLine = `Hi ${job.customerName}, payment received. ${c.name} will inspect your ${vehicle} on ${when} (${quote.checkPoints}-point inspection). Job ID ${job.jobCode}.`;
  await Promise.allSettled([
    sendEmail(c.pocEmail || c.email, `Quote accepted — ${job.jobCode}`, `<p>Your quote of AED ${fee} was accepted and paid.</p><ul><li><b>Vehicle:</b> ${esc(vehicle)}</li><li><b>Location:</b> ${esc(where)}</li><li><b>Arrive:</b> ${esc(when)}</li><li><b>Check points:</b> ${quote.checkPoints}</li></ul><p><a href="${dash}">Open My Jobs and assign an inspector</a>.</p><p>— The Wheeler Dealers</p>`),
    ...(c.pocMobile || c.phone ? [sendSms((c.pocMobile || c.phone)!, companyLine, true)] : []),
    sendEmail(job.customerEmail, `Inspection booked — ${job.jobCode}`, `<p>Hi ${esc(job.customerName)},</p><p>Payment received. <b>${esc(c.name)}</b> will inspect your ${esc(vehicle)} on <b>${esc(when)}</b> (${quote.checkPoints}-point inspection, AED ${fee} incl. VAT).</p><p>Job ID: ${esc(job.jobCode)} — track it under My Bookings &amp; Reports: ${getBaseUrl()}/account</p><p>— The Wheeler Dealers</p>`),
    sendSms(job.customerMobile, customerLine),
    emailInvoice(jobId),
  ]);
  return true;
}

export function dubaiDate(d: Date): string {
  return d.toLocaleDateString("en-GB", { timeZone: "Asia/Dubai", weekday: "short", day: "numeric", month: "short" });
}
export function dubaiTime(d: Date): string {
  return d.toLocaleTimeString("en-US", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit" });
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
}
