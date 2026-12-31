import type { Metadata } from "next";
import { WideContent } from "@/components/layout/wide-content";
import { OldObservations } from "@/components/wxproducts/old-observations";

export const metadata: Metadata = {
  title: "Old observations",
  description:
    "Type or upload old hours of station 78958, and approve what somebody else entered.",
};

export default function OldObservationsPage() {
  return (
    <WideContent className="space-y-5">
      <OldObservations />
    </WideContent>
  );
}
