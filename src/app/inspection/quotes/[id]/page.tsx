import type { Metadata } from "next";
import InspectionQuotesPage from "@/components/InspectionQuotesPage";

export const metadata: Metadata = {
  title: "Your inspection quotes — The Wheeler Dealers",
  robots: { index: false, follow: false },
};

/** "Get quotes" request: the customer compares partner quotes and picks one. */
export default async function InspectionQuotesRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InspectionQuotesPage jobId={id} />;
}
