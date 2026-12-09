"use client";

/** How the customer books an inspection: instant (fixed price) or by comparing partner quotes. */
export type PricingMode = "fixed" | "quotes";

export const typeParam = (m: PricingMode) => (m === "quotes" ? "quotes" : "instant");
export const parseTypeParam = (v?: string | null): PricingMode | null => (v === "quotes" ? "quotes" : v === "instant" ? "fixed" : null);

function BoltIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
    </svg>
  );
}

function CompareIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7h13M3 7l3-3M3 7l3 3M21 17H8M21 17l-3-3M21 17l-3 3" />
    </svg>
  );
}

function Tick() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function typeInfo(mode: PricingMode, fee: string) {
  return mode === "fixed"
    ? {
        title: "Instant Booking",
        tag: `${fee} · fixed price`,
        lead: "Book now at one fixed price.",
        points: ["Fixed price incl. 5% VAT — no waiting", "Pay online now (card or Tamara)", "The first available approved partner takes your job"],
        Icon: BoltIcon,
      }
    : {
        title: "Get Quotes",
        tag: "Compare offers",
        lead: "Inspection companies compete for your job.",
        points: ["Companies send price, arrival time and number of checks", "Compare and choose the offer you like", "Pay only when you accept a quote"],
        Icon: CompareIcon,
      };
}

/** Step 1 of booking: the two booking types as large cards. */
export function BookingTypeChooser({ fee, onPick, compact = false }: { fee: string; onPick: (m: PricingMode) => void; compact?: boolean }) {
  return (
    <div className={`grid gap-3 ${compact ? "" : "sm:grid-cols-2 sm:gap-4"}`}>
      {(["fixed", "quotes"] as PricingMode[]).map((m) => {
        const t = typeInfo(m, fee);
        return (
          <button
            key={m}
            type="button"
            onClick={() => onPick(m)}
            className="group flex flex-col rounded-2xl border-2 border-neutral-200 bg-white p-5 text-left transition-all hover:-translate-y-0.5 hover:border-red-600 hover:shadow-lg focus:outline-none focus-visible:ring-4 focus-visible:ring-red-300"
          >
            <span className="flex items-start justify-between gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-600 transition-colors group-hover:bg-red-600 group-hover:text-white">
                <t.Icon />
              </span>
              <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-neutral-600">{t.tag}</span>
            </span>
            <span className="mt-4 block text-lg font-extrabold text-neutral-900">{t.title}</span>
            <span className="mt-0.5 block text-sm text-neutral-600">{t.lead}</span>
            {!compact && (
              <ul className="mt-3 space-y-1.5 text-sm text-neutral-600">
                {t.points.map((p) => (
                  <li key={p} className="flex items-start gap-2">
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-green-100 text-green-700"><Tick /></span>
                    {p}
                  </li>
                ))}
              </ul>
            )}
            <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-red-600">
              {m === "fixed" ? "Book instantly" : "Get quotes"}
              <span aria-hidden className="transition-transform group-hover:translate-x-0.5">→</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Small "you chose X · Change" line shown above the AI / form switch. */
export function BookingTypeBadge({ fee, mode, onChange }: { fee: string; mode: PricingMode; onChange?: () => void }) {
  const t = typeInfo(mode, fee);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-neutral-50 px-3 py-2 text-sm">
      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-600 text-white"><t.Icon className="h-4 w-4" /></span>
      <span className="font-semibold text-neutral-900">{t.title}</span>
      <span className="text-neutral-500">· {t.tag}</span>
      {onChange && (
        <button type="button" onClick={onChange} className="ml-auto text-xs font-semibold text-red-600 underline underline-offset-2 hover:text-red-700">
          Change
        </button>
      )}
    </div>
  );
}

/** Sidebar explaining the two booking types, with the chosen one highlighted. */
export function BookingTypeSidebar({ fee, mode, onChange }: { fee: string; mode: PricingMode; onChange?: () => void }) {
  return (
    <aside className="hidden h-fit rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm lg:block">
      <h2 className="text-sm font-semibold text-neutral-900">Two ways to book</h2>
      <div className="mt-3 space-y-3">
        {(["fixed", "quotes"] as PricingMode[]).map((m) => {
          const t = typeInfo(m, fee);
          const on = m === mode;
          return (
            <div key={m} className={`rounded-xl border-2 p-3.5 ${on ? "border-red-600 bg-red-50/40" : "border-neutral-200"}`}>
              {on && <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-red-600">✓ Your choice</p>}
              <div className="flex items-center gap-2">
                <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${on ? "bg-red-600 text-white" : "bg-red-50 text-red-600"}`}><t.Icon className="h-4 w-4" /></span>
                <span className="text-sm font-bold text-neutral-900">{t.title}</span>
              </div>
              <p className={`mt-1.5 text-xs font-semibold ${m === "fixed" ? "text-neutral-900" : "text-neutral-700"}`}>{m === "fixed" ? `${fee} incl. VAT` : "Price set by the companies' quotes"}</p>
              <ul className="mt-2 space-y-1 text-xs text-neutral-600">
                {t.points.map((p) => (
                  <li key={p} className="flex items-start gap-1.5">
                    <span className="mt-0.5 text-green-600"><Tick /></span>
                    {p}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      {onChange && (
        <button type="button" onClick={onChange} className="mt-3 w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50">
          Switch to {mode === "fixed" ? "Get Quotes" : "Instant Booking"}
        </button>
      )}
      <p className="mt-3 text-[11px] leading-relaxed text-neutral-500">🔒 Secure online payment by card or Tamara. Expert, approved inspectors · digital report.</p>
    </aside>
  );
}
