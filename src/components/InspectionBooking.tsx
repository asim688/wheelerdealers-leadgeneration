"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import BrandLogo from "./BrandLogo";
import InspectionBookingChat from "./InspectionBookingChat";
import InspectionBookingWizard from "./InspectionBookingWizard";
import { BookingTypeChooser, parseTypeParam, typeParam, type PricingMode } from "./InspectionBookingType";
import { useInspectionFee } from "./useInspectionFee";

/**
 * Inspection booking in two choices:
 *   1. Instant Booking (fixed price) or Get Quotes (partner companies quote)
 *   2. Book with the AI assistant or fill a form
 * `initialMode` (?mode=form) and `initialType` (?type=instant|quotes) let a caller skip a choice.
 */
export default function InspectionBooking({
  initialMode = "chat",
  initialType,
}: {
  initialMode?: "chat" | "form";
  initialType?: string;
}) {
  const fee = useInspectionFee();
  const [mode, setMode] = useState<"chat" | "form">(initialMode);
  const [pricingMode, setPricingMode] = useState<PricingMode | null>(parseTypeParam(initialType));

  // Keep the choice in the URL so a refresh stays on the same step.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (pricingMode) url.searchParams.set("type", typeParam(pricingMode));
    else url.searchParams.delete("type");
    window.history.replaceState(null, "", url.toString());
  }, [pricingMode]);

  if (!pricingMode) {
    return (
      <div className="flex min-h-screen flex-col bg-neutral-50">
        <header className="sticky top-0 z-30 border-b border-neutral-200 bg-white">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-3">
            <Link href="/inspection" aria-label="Inspection home">
              <BrandLogo size="sm" />
            </Link>
            <Link href="/inspection" className="text-sm font-medium text-neutral-500 hover:text-neutral-800">
              Cancel
            </Link>
          </div>
        </header>
        <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8 sm:py-12">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-red-600">Step 1 of 2</p>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-neutral-900 sm:text-3xl">Book Your Inspection</h1>
          <p className="mt-1 text-sm text-neutral-600">How would you like to book? Next you can book with our AI assistant or fill a short form.</p>
          <div className="mt-6">
            <BookingTypeChooser fee={fee} onPick={setPricingMode} />
          </div>
          <p className="mt-6 text-center text-xs text-neutral-500">🔒 Secure online payment by card or Tamara · approved inspection partners · digital report</p>
        </main>
      </div>
    );
  }

  const toggle = () => setPricingMode((m) => (m === "quotes" ? "fixed" : "quotes"));

  if (mode === "form") {
    return <InspectionBookingWizard pricingMode={pricingMode} onChangeType={toggle} onSwitchToChat={() => setMode("chat")} />;
  }
  return <InspectionBookingChat pricingMode={pricingMode} onChangeType={toggle} onFallback={() => setMode("form")} />;
}
