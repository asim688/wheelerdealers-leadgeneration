import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCompanyId } from "@/lib/auth";
import { rateLimitRequest } from "@/lib/rateLimit";
import { QUOTE_MAX_AED, QUOTE_MIN_AED, coversEmirate, notifyCustomerQuotes, quoteEligibility } from "@/lib/inspectionQuotes";

export const runtime = "nodejs";

/**
 * POST /api/company/quotes/[jobId]
 *   { action: "quote", price, arriveAt, checkPoints, note? }  send or update this company's quote
 *   { action: "withdraw" }                                     withdraw it
 * Only while the request is open for quotes (not while the customer is paying).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const rl = rateLimitRequest(req, "company-quote", 30, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 });
  const companyId = getCompanyId(req);
  if (!companyId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const elig = await quoteEligibility(companyId);
  if (!elig.ok) return NextResponse.json({ error: elig.error, code: elig.code }, { status: elig.status });
  const { jobId } = await params;

  let body: { action?: string; price?: unknown; arriveAt?: unknown; checkPoints?: unknown; note?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const now = new Date();
  const job = await prisma.inspectionJob.findUnique({ where: { id: jobId } });
  if (!job || job.pricingMode !== "quotes") return NextResponse.json({ error: "Request not found." }, { status: 404 });
  const open = job.status === "quoting" && !!job.quotesCloseAt && job.quotesCloseAt > now;
  if (!open) {
    return NextResponse.json({ error: job.status === "payment_pending" ? "The customer is paying for a quote right now — quotes are locked." : "This request is closed for quotes." }, { status: 409 });
  }
  if (!coversEmirate(elig.company.areas, job.emirate)) return NextResponse.json({ error: "This request is outside your service areas." }, { status: 403 });

  if (body.action === "withdraw") {
    await prisma.inspectionQuote.updateMany({ where: { jobId, companyId, status: "active" }, data: { status: "withdrawn" } });
    return NextResponse.json({ ok: true });
  }
  if (body.action !== "quote") return NextResponse.json({ error: "Unknown action." }, { status: 400 });

  // Price, arrival time and check points are all mandatory.
  const price = Number(body.price);
  if (!Number.isInteger(price) || price < QUOTE_MIN_AED || price > QUOTE_MAX_AED) {
    return NextResponse.json({ error: `Enter the total price in whole AED (incl. VAT), between ${QUOTE_MIN_AED} and ${QUOTE_MAX_AED}.` }, { status: 400 });
  }
  const arriveAt = new Date(String(body.arriveAt ?? ""));
  if (Number.isNaN(arriveAt.getTime()) || arriveAt.getTime() < now.getTime() + 30 * 60_000 || arriveAt.getTime() > now.getTime() + 30 * 86_400_000) {
    return NextResponse.json({ error: "Enter when your inspector can be at the car (at least 30 minutes from now, within 30 days)." }, { status: 400 });
  }
  const checkPoints = Number(body.checkPoints);
  if (!Number.isInteger(checkPoints) || checkPoints < 20 || checkPoints > 1000) {
    return NextResponse.json({ error: "Enter how many points your inspection checks (20–1000)." }, { status: 400 });
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) || null : null;

  const before = await prisma.inspectionQuote.count({ where: { jobId, status: "active" } });
  const data = { priceFils: price * 100, arriveAt, checkPoints, note, status: "active" };
  await prisma.inspectionQuote.upsert({
    where: { jobId_companyId: { jobId, companyId } },
    create: { jobId, companyId, ...data },
    update: data,
  });
  if (before === 0) await notifyCustomerQuotes(job).catch((e) => console.error("quotes: notify customer failed", e));
  return NextResponse.json({ ok: true });
}
