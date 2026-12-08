"use client";

import { useCallback, useEffect, useState } from "react";

interface QuoteRequest {
  id: string;
  jobCode: string;
  vehicle: string;
  trim: string | null;
  transmission: string | null;
  fuelType: string | null;
  area: string;
  preferredAt: string | null;
  notes: string | null;
  quotesCloseAt: string | null;
  quotesCount: number;
  myQuote: { priceAed: number; arriveAt: string; checkPoints: number; note: string | null } | null;
}

interface MyQuote {
  id: string;
  jobId: string;
  jobCode: string;
  vehicle: string;
  area: string;
  priceAed: number;
  arriveAt: string;
  checkPoints: number;
  status: string;
}

interface Data {
  eligible: { ok: boolean; error?: string; code?: string };
  requests: QuoteRequest[];
  mine: MyQuote[];
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const minsLeft = (iso: string | null) => (iso ? Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60_000)) : 0);

/** "datetime-local" value in Dubai time (UTC+4, no DST). */
function toLocalInput(d: Date): string {
  const dubai = new Date(d.getTime() + 4 * 3_600_000);
  return dubai.toISOString().slice(0, 16);
}

const STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: "Waiting for customer", cls: "bg-amber-100 text-amber-800" },
  accepted: { label: "Won — job assigned", cls: "bg-green-100 text-green-700" },
  rejected: { label: "Customer chose another", cls: "bg-neutral-100 text-neutral-500" },
  withdrawn: { label: "Withdrawn", cls: "bg-neutral-100 text-neutral-500" },
  closed: { label: "Request cancelled", cls: "bg-neutral-100 text-neutral-500" },
};

/** Inspection company dashboard: customer requests asking for quotes (reverse bidding). */
export default function CompanyQuotesPanel({ onCount }: { onCount?: (n: number) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/company/quotes", { cache: "no-store" });
    if (!res.ok) return;
    const d = (await res.json()) as Data;
    setData(d);
    onCount?.(d.requests.filter((r) => !r.myQuote).length);
  }, [onCount]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const send = async (jobId: string, body: Record<string, unknown>, ok: string) => {
    setNotice(null);
    const res = await fetch(`/api/company/quotes/${jobId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      setNotice(d.error || "Could not save. Please try again.");
      return false;
    }
    setNotice(ok);
    await load();
    return true;
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-neutral-900">Quote Requests</h2>
        <p className="text-sm text-neutral-500">
          Customers asking for inspection quotes in your area. Send your total price (incl. VAT), when your inspector can be at the car and how many
          points you check. The customer compares all quotes and pays for the one they choose — that job is then yours.
        </p>
      </div>

      {data && !data.eligible.ok && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{data.eligible.error}</p>
      )}
      {notice && <p className="rounded-xl bg-neutral-900 px-4 py-3 text-sm text-white">{notice}</p>}

      {!data ? (
        <p className="rounded-2xl border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-400">Loading…</p>
      ) : data.requests.length === 0 ? (
        <p className="rounded-2xl border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-400">
          No open quote requests right now — your Point of Contact gets a WhatsApp when a customer asks for quotes.
        </p>
      ) : (
        <ul className="space-y-3">
          {data.requests.map((r) => (
            <RequestCard key={r.id} r={r} canQuote={data.eligible.ok} onSend={send} />
          ))}
        </ul>
      )}

      {data && data.mine.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-neutral-800">Your recent quotes</h3>
          <div className="overflow-x-auto rounded-2xl border border-neutral-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-neutral-50 text-left text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                <tr><th className="px-4 py-2">Request</th><th className="px-4 py-2">Your quote</th><th className="px-4 py-2">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.mine.map((q) => {
                  const st = STATUS[q.status] ?? { label: q.status, cls: "bg-neutral-100 text-neutral-500" };
                  return (
                    <tr key={q.id}>
                      <td className="px-4 py-2.5"><p className="font-medium text-neutral-900">{q.vehicle}</p><p className="text-xs text-neutral-500">{q.area} · <span className="font-mono">{q.jobCode}</span></p></td>
                      <td className="px-4 py-2.5 text-neutral-700">AED {q.priceAed} · {q.checkPoints} pts · {when(q.arriveAt)}</td>
                      <td className="px-4 py-2.5"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${st.cls}`}>{st.label}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function RequestCard({ r, canQuote, onSend }: { r: QuoteRequest; canQuote: boolean; onSend: (jobId: string, body: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState(r.myQuote ? String(r.myQuote.priceAed) : "");
  const [arrive, setArrive] = useState(r.myQuote ? toLocalInput(new Date(r.myQuote.arriveAt)) : r.preferredAt && new Date(r.preferredAt).getTime() > Date.now() + 3_600_000 ? toLocalInput(new Date(r.preferredAt)) : "");
  const [points, setPoints] = useState(r.myQuote ? String(r.myQuote.checkPoints) : "");
  const [note, setNote] = useState(r.myQuote?.note ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setErr(null);
    if (!(Number.isInteger(Number(price)) && Number(price) >= 50)) return setErr("Enter your total price in whole AED (incl. VAT).");
    if (!arrive) return setErr("Enter when your inspector can be at the car.");
    if (!(Number.isInteger(Number(points)) && Number(points) >= 20)) return setErr("Enter how many points your inspection checks.");
    setBusy(true);
    // datetime-local is Dubai time (UTC+4).
    const ok = await onSend(r.id, { action: "quote", price: Number(price), arriveAt: new Date(`${arrive}:00+04:00`).toISOString(), checkPoints: Number(points), note }, r.myQuote ? "Quote updated." : "Quote sent to the customer.");
    setBusy(false);
    if (ok) setOpen(false);
  };

  return (
    <li className="rounded-2xl border border-neutral-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-purple-600">Quote request</p>
            <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-600">⏱ {minsLeft(r.quotesCloseAt)} min left</span>
            <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-600">{r.quotesCount} quote{r.quotesCount === 1 ? "" : "s"} so far</span>
          </div>
          <h3 className="mt-1 text-lg font-bold text-neutral-900">{r.vehicle}</h3>
          <div className="mt-1.5 space-y-0.5 text-sm text-neutral-600">
            {(r.trim || r.transmission || r.fuelType) && <p>🚗 {[r.trim, r.transmission, r.fuelType].filter(Boolean).join(" · ")}</p>}
            <p>📍 {r.area}</p>
            <p>🗓 Customer prefers: {r.preferredAt ? when(r.preferredAt) : "Flexible"}</p>
            {r.notes && <p>📝 {r.notes}</p>}
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-neutral-400">{r.jobCode}</p>
        </div>
        <div className="text-right">
          {r.myQuote ? (
            <div className="rounded-xl bg-green-50 px-3 py-2 text-left text-sm text-green-900 ring-1 ring-green-200">
              <p className="font-bold">Your quote: AED {r.myQuote.priceAed}</p>
              <p className="text-xs">{r.myQuote.checkPoints} points · {when(r.myQuote.arriveAt)}</p>
            </div>
          ) : null}
          {canQuote && !open && (
            <div className="mt-2 flex justify-end gap-2">
              <button onClick={() => setOpen(true)} className="rounded-md bg-red-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-red-700">
                {r.myQuote ? "Update quote" : "Send quote"}
              </button>
              {r.myQuote && (
                <button onClick={() => void onSend(r.id, { action: "withdraw" }, "Quote withdrawn.")} className="rounded-md border border-neutral-300 px-3 py-2.5 text-sm text-neutral-700 hover:bg-neutral-50">
                  Withdraw
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {open && (
        <div className="mt-4 rounded-xl bg-neutral-50 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-neutral-700">Total price — AED incl. VAT <span className="text-red-500">*</span></span>
              <input type="number" min={50} step={1} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="e.g. 300" className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-red-500" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-neutral-700">Inspector at the car <span className="text-red-500">*</span></span>
              <input type="datetime-local" value={arrive} onChange={(e) => setArrive(e.target.value)} className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-red-500" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-neutral-700">Check points <span className="text-red-500">*</span></span>
              <input type="number" min={20} step={1} value={points} onChange={(e) => setPoints(e.target.value)} placeholder="e.g. 300" className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-red-500" />
            </label>
            <label className="block text-sm sm:col-span-3">
              <span className="mb-1 block font-medium text-neutral-700">What&apos;s included <span className="font-normal text-neutral-400">(optional)</span></span>
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Computer diagnostics, paint thickness, underbody, road test" className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-red-500" />
            </label>
          </div>
          <p className="mt-2 text-xs text-neutral-500">Dubai time. Wheeler Dealers&apos; commission is taken from this price as per your agreement.</p>
          {err && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
          <div className="mt-3 flex gap-2">
            <button disabled={busy} onClick={() => void submit()} className="rounded-md bg-red-600 px-5 py-2 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50">
              {busy ? "Saving…" : r.myQuote ? "Save quote" : "Send quote"}
            </button>
            <button onClick={() => setOpen(false)} className="rounded-md border border-neutral-300 px-4 py-2 text-sm">Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}
