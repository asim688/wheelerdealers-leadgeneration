import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCompanyId } from "@/lib/auth";
import { coversEmirate, openQuoteRequestWhere, quoteEligibility } from "@/lib/inspectionQuotes";

export const runtime = "nodejs";

/**
 * GET /api/company/quotes — inspection requests asking for quotes (in the
 * company's service areas) plus the company's own recent quotes. Customer
 * contact details are never shown here; the full address follows only once
 * the customer pays for this company's quote.
 */
export async function GET(req: NextRequest) {
  const companyId = getCompanyId(req);
  if (!companyId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const elig = await quoteEligibility(companyId);
  const company = await prisma.inspectionCompany.findUnique({ where: { id: companyId }, select: { areas: true, partnerType: true } });
  if (!company || company.partnerType !== "inspection") return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const now = new Date();
  const [open, mine] = await Promise.all([
    prisma.inspectionJob.findMany({
      where: openQuoteRequestWhere(now),
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { quotes: { where: { status: "active" }, select: { companyId: true, priceFils: true, arriveAt: true, checkPoints: true, note: true } } },
    }),
    prisma.inspectionQuote.findMany({
      where: { companyId, updatedAt: { gt: new Date(now.getTime() - 14 * 86_400_000) } },
      orderBy: { updatedAt: "desc" },
      take: 50,
      include: { job: { select: { jobCode: true, status: true, make: true, model: true, year: true, city: true, emirate: true, acceptedQuoteId: true } } },
    }),
  ]);

  return NextResponse.json({
    eligible: elig.ok ? { ok: true } : { ok: false, error: elig.error, code: elig.code },
    requests: open
      .filter((j) => coversEmirate(company.areas, j.emirate))
      .map((j) => {
        const my = j.quotes.find((q) => q.companyId === companyId);
        return {
          id: j.id,
          jobCode: j.jobCode,
          vehicle: [j.year, j.make, j.model].filter(Boolean).join(" ") || "Vehicle",
          trim: j.trim,
          transmission: j.transmission,
          fuelType: j.fuelType,
          area: [j.city, j.emirate].filter(Boolean).join(", ") || "UAE",
          preferredAt: j.scheduledAt?.toISOString() ?? null,
          notes: j.notes,
          quotesCloseAt: j.quotesCloseAt?.toISOString() ?? null,
          quotesCount: j.quotes.length,
          myQuote: my ? { priceAed: my.priceFils / 100, arriveAt: my.arriveAt.toISOString(), checkPoints: my.checkPoints, note: my.note } : null,
        };
      }),
    mine: mine.map((q) => ({
      id: q.id,
      jobId: q.jobId,
      jobCode: q.job.jobCode,
      vehicle: [q.job.year, q.job.make, q.job.model].filter(Boolean).join(" ") || "Vehicle",
      area: [q.job.city, q.job.emirate].filter(Boolean).join(", ") || "UAE",
      priceAed: q.priceFils / 100,
      arriveAt: q.arriveAt.toISOString(),
      checkPoints: q.checkPoints,
      status: q.status === "active" && q.job.status === "cancelled" ? "closed" : q.status,
    })),
  });
}
