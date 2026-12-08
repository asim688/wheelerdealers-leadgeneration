"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import BrandLogo from "./BrandLogo";

interface Quote {
  id: string;
  company: string;
  completedJobs: number;
  priceAed: number;
  arriveAt: string;
  checkPoints: number;
  note: string | null;
  status: string;
  expired: boolean;
  phone: string | null;
}

interface Info {
  job: {
    id: string;
    jobCode: string;
    status: string;
    vehicle: string;
    address: string;
    preferredAt: string | null;
    notes: string | null;
    quotesCloseAt: string | null;
    quotesOpen: boolean;
    pendingQuoteId: string | null;
    acceptedQuoteId: string | null;
    fee: number | null;
    paid: boolean;
    canSwitch: boolean;
    payUrl: string | null;
  };
  quotes: Quote[];
}

type Sort = "price" | "arrival" | "points";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function fromNow(iso: string): string {
  const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  if (mins < 60) return `in ${Math.max(mins, 0)} min`;
  const h = Math.round(mins / 60);
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

const STEPS = [
  { key: "quoting", label: "Collecting quotes" },
  { key: "payment_pending", label: "Quote chosen" },
  { key: "accepted", label: "Booked" },
  { key: "report", label: "Report" },
];

function stepIndex(status: string): number {
  if (status === "quoting") return 0;
  if (status === "payment_pending") return 1;
  if (["accepted", "in_progress"].includes(status)) return 2;
  if (["report_submitted", "completed"].includes(status)) return 3;
  return 0;
}

/** Customer view of a "Get quotes" inspection request: compare partner quotes and pick one. */
export default function InspectionQuotesPage({ jobId }: { jobId: string }) {
  const router = useRouter();
  const [info, setInfo] = useState<Info | null>(null);
  const [loginRequired, setLoginRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("price");
  const [busy, setBusy] = useState<string | null>(null);
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch(`/api/inspection/quotes/${jobId}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.loginRequired) return setLoginRequired(true);
    if (!res.ok) return setError(data.error || "Could not load your request.");
    setError(null);
    setInfo(data as Info);
  }, [jobId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    const c = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => {
      clearInterval(t);
      clearInterval(c);
    };
  }, [load]);

  const act = async (body: Record<string, unknown>, key: string) => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch(`/api/inspection/quotes/${jobId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(data.error || "Something went wrong. Please try again.");
        return null;
      }
      return data;
    } catch {
      setNotice("Network error. Please try again.");
      return null;
    } finally {
      setBusy(null);
    }
  };

  const accept = async (q: Quote) => {
    const d = await act({ action: "accept", quoteId: q.id }, q.id);
    if (!d) return;
    if (d.payUrl) return router.push(d.payUrl);
    setNotice(d.awarded ? `Booked with ${q.company}. They have been notified.` : "Updated.");
    await load();
  };

  const sorted = useMemo(() => {
    const list = [...(info?.quotes ?? [])];
    if (sort === "price") list.sort((a, b) => a.priceAed - b.priceAed || +new Date(a.arriveAt) - +new Date(b.arriveAt));
    if (sort === "arrival") list.sort((a, b) => +new Date(a.arriveAt) - +new Date(b.arriveAt) || a.priceAed - b.priceAed);
    if (sort === "points") list.sort((a, b) => b.checkPoints - a.checkPoints || a.priceAed - b.priceAed);
    return list;
  }, [info, sort]);

  const best = useMemo(() => {
    const qs = (info?.quotes ?? []).filter((q) => q.status === "active" && !q.expired);
    if (!qs.length) return {} as Record<string, string>;
    const tag: Record<string, string> = {};
    const byPrice = [...qs].sort((a, b) => a.priceAed - b.priceAed)[0];
    const byTime = [...qs].sort((a, b) => +new Date(a.arriveAt) - +new Date(b.arriveAt))[0];
    const byPoints = [...qs].sort((a, b) => b.checkPoints - a.checkPoints)[0];
    tag[byPrice.id] = "Lowest price";
    if (!tag[byTime.id]) tag[byTime.id] = "Fastest";
    if (!tag[byPoints.id] && qs.length > 1) tag[byPoints.id] = "Most checks";
    return tag;
  }, [info]);

  const job = info?.job;
  const accepted = job?.acceptedQuoteId ? info?.quotes.find((q) => q.id === job.acceptedQuoteId) : null;
  const pending = job?.pendingQuoteId ? info?.quotes.find((q) => q.id === job.pendingQuoteId) : null;
  const closed = job ? job.status === "quoting" && !job.quotesOpen : false;
  const minsLeft = job?.quotesCloseAt ? Math.max(0, Math.round((new Date(job.quotesCloseAt).getTime() - Date.now()) / 60_000)) : 0;

  return (
    <div className="min-h-screen bg-neutral-50 px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-3xl">
        <div className="mb-6 flex items-center justify-between">
          <Link href="/"><BrandLogo size="md" /></Link>
          <Link href="/account" className="rounded-full border border-neutral-300 px-3.5 py-1.5 text-sm font-medium text-neutral-800 hover:bg-white">My Bookings</Link>
        </div>

        {loginRequired ? (
          <Card>
            <div className="text-center">
              <h1 className="text-xl font-bold text-neutral-900">Sign in to see your quotes</h1>
              <p className="mt-2 text-sm text-neutral-600">Please sign in with the mobile number you used for this request.</p>
              <Link href="/account" className="mt-5 inline-block rounded-md bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700">Sign in</Link>
            </div>
          </Card>
        ) : !job ? (
          <Card><p className="text-center text-sm text-neutral-500">{error ?? "Loading your request…"}</p></Card>
        ) : (
          <>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-red-600">Inspection quotes</p>
                  <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-neutral-900">{job.vehicle}</h1>
                  <p className="mt-0.5 font-mono text-xs text-neutral-400">{job.jobCode}</p>
                </div>
                {job.status === "quoting" && (
                  job.quotesOpen ? (
                    <span className="inline-flex items-center gap-2 rounded-full bg-green-50 px-3 py-1 text-xs font-semibold text-green-700 ring-1 ring-green-200">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-green-500" /> Open for quotes · {minsLeft} min left
                    </span>
                  ) : (
                    <span className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-semibold text-neutral-600">Quotes closed</span>
                  )
                )}
                {job.status === "cancelled" && <span className="rounded-full bg-neutral-200 px-3 py-1 text-xs font-semibold text-neutral-600">Cancelled</span>}
              </div>

              {job.status !== "cancelled" && (
                <ol className="mt-5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                  {STEPS.map((s, i) => {
                    const idx = stepIndex(job.status);
                    return (
                      <li key={s.key} className="flex items-center gap-1.5">
                        <span className={`rounded-full px-2.5 py-1 ${i < idx ? "bg-green-100 text-green-700" : i === idx ? "bg-red-600 text-white" : "bg-neutral-100 text-neutral-400"}`}>{s.label}</span>
                        {i < STEPS.length - 1 && <span className="text-neutral-300">›</span>}
                      </li>
                    );
                  })}
                </ol>
              )}

              <dl className="mt-5 grid gap-3 rounded-xl bg-neutral-50 p-4 text-sm sm:grid-cols-2">
                <div><dt className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Car location</dt><dd className="text-neutral-800">{job.address || "—"}</dd></div>
                <div><dt className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{job.acceptedQuoteId ? "Inspection time" : "Your preferred time"}</dt><dd className="text-neutral-800">{job.preferredAt ? when(job.preferredAt) : "Flexible"}</dd></div>
                {job.notes && <div className="sm:col-span-2"><dt className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Notes</dt><dd className="text-neutral-800">{job.notes}</dd></div>}
              </dl>
            </Card>

            {notice && <p className="mt-4 rounded-xl bg-neutral-900 px-4 py-3 text-sm text-white">{notice}</p>}

            {accepted ? (
              <Card className="mt-4 border-green-200 bg-green-50">
                <p className="text-base font-bold text-green-900">Booked with {accepted.company}</p>
                <p className="mt-1 text-sm text-green-900">
                  AED {accepted.priceAed} incl. VAT · {accepted.checkPoints}-point inspection · arriving {when(accepted.arriveAt)}
                  {accepted.phone && <> · <a href={`tel:${accepted.phone}`} className="font-semibold underline">{accepted.phone}</a></>}
                </p>
                <p className="mt-2 text-xs text-green-800">You will get the verified report under My Bookings &amp; Reports.</p>
              </Card>
            ) : job.status === "payment_pending" && pending ? (
              <Card className="mt-4 border-red-200">
                <p className="text-base font-bold text-neutral-900">You chose {pending.company}</p>
                <p className="mt-1 text-sm text-neutral-600">AED {pending.priceAed} incl. VAT · {pending.checkPoints} checks · arriving {when(pending.arriveAt)}. Pay to confirm the booking.</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Link href={job.payUrl ?? `/inspection/pay/${job.id}`} className="rounded-lg bg-red-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-red-700">Pay AED {pending.priceAed}</Link>
                  {job.canSwitch && (
                    <button disabled={!!busy} onClick={async () => { if (await act({ action: "back" }, "back")) await load(); }} className="rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50">
                      Choose another quote
                    </button>
                  )}
                </div>
              </Card>
            ) : null}

            {job.status === "quoting" && (
              <section className="mt-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-lg font-bold text-neutral-900">Quotes {info!.quotes.length > 0 && <span className="text-neutral-400">({info!.quotes.length})</span>}</h2>
                  {info!.quotes.length > 1 && (
                    <div className="flex rounded-lg border border-neutral-300 bg-white p-0.5 text-xs font-semibold">
                      {(["price", "arrival", "points"] as Sort[]).map((s) => (
                        <button key={s} onClick={() => setSort(s)} className={`rounded-md px-3 py-1.5 ${sort === s ? "bg-red-600 text-white" : "text-neutral-600"}`}>
                          {s === "price" ? "Lowest price" : s === "arrival" ? "Earliest arrival" : "Most checks"}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <p className="mt-1 text-xs text-neutral-500">
                  Approved inspection companies send their total price (incl. VAT), when they can be at your car and how many points they check. Nothing is chosen for you — you pay only when you accept a quote.
                </p>

                {closed && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                    <span>Quotes are closed{info!.quotes.length ? " — you can still accept one below" : ""}.</span>
                    <button disabled={!!busy} onClick={async () => { if (await act({ action: "reopen" }, "reopen")) { setNotice("Asked inspection companies again — quotes are open for another 60 minutes."); await load(); } }} className="rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100 disabled:opacity-50">
                      Ask companies again (60 min)
                    </button>
                  </div>
                )}

                {sorted.length === 0 ? (
                  <div className="mt-4 rounded-2xl border border-dashed border-neutral-300 bg-white p-8 text-center">
                    <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-red-50"><span className="h-2.5 w-2.5 animate-ping rounded-full bg-red-500" /></div>
                    <p className="text-sm font-semibold text-neutral-800">Waiting for quotes from inspection companies…</p>
                    <p className="mt-1 text-xs text-neutral-500">This page updates by itself. We will also send you an SMS and email when quotes arrive.</p>
                  </div>
                ) : (
                  <ul className="mt-4 space-y-3">
                    {sorted.map((q) => (
                      <li key={q.id} className={`rounded-2xl border bg-white p-4 sm:p-5 ${q.expired ? "opacity-60" : "border-neutral-200 hover:border-neutral-300"}`}>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2 text-base font-bold text-neutral-900">
                              {q.company}
                              {best[q.id] && <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-red-700 ring-1 ring-red-200">{best[q.id]}</span>}
                            </p>
                            <p className="text-xs text-neutral-500">Approved partner{q.completedJobs ? ` · ${q.completedJobs} completed inspection${q.completedJobs === 1 ? "" : "s"}` : ""}</p>
                          </div>
                          <p className="text-right">
                            <span className="block text-2xl font-extrabold text-red-700">AED {q.priceAed}</span>
                            <span className="text-[11px] text-neutral-400">incl. 5% VAT</span>
                          </p>
                        </div>
                        <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                          <div className="rounded-xl bg-neutral-50 px-3 py-2">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Arrives</p>
                            <p className="font-semibold text-neutral-900">{when(q.arriveAt)}</p>
                            <p className="text-[11px] text-neutral-500">{q.expired ? "time has passed" : fromNow(q.arriveAt)}</p>
                          </div>
                          <div className="rounded-xl bg-neutral-50 px-3 py-2">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">Inspection</p>
                            <p className="font-semibold text-neutral-900">{q.checkPoints}-point check</p>
                          </div>
                          <div className="col-span-2 flex items-end sm:col-span-1">
                            <button
                              disabled={!!busy || q.expired}
                              onClick={() => void accept(q)}
                              className="w-full rounded-xl bg-neutral-900 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {busy === q.id ? "Please wait…" : `Accept & pay AED ${q.priceAed}`}
                            </button>
                          </div>
                        </div>
                        {q.note && <p className="mt-3 text-sm text-neutral-600"><span className="font-semibold text-neutral-800">What&apos;s included:</span> {q.note}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {job.status === "quoting" && (
              <button
                disabled={!!busy}
                onClick={async () => {
                  if (!window.confirm("Cancel this quote request?")) return;
                  setBusy("cancel");
                  const res = await fetch(`/api/customer/bookings/${job.id}/cancel`, { method: "POST" });
                  const d = await res.json().catch(() => ({}));
                  setBusy(null);
                  setNotice(res.ok ? "Request cancelled." : d.error || "Could not cancel.");
                  await load();
                }}
                className="mt-6 rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
              >
                Cancel request
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm sm:p-6 ${className}`}>{children}</div>;
}
