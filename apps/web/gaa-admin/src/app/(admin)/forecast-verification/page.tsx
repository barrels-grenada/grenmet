import type { Metadata } from "next";
import { VerificationDesk } from "@/components/forecast-verification/verification-desk";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = {
  title: "Forecast verification",
  description: "Published forecasts scored against approved MBIA observations.",
};

export default function ForecastVerificationPage() {
  return (
    <div className="space-y-5">
      <PageHeader
        description="The published forecast scored against the approved wxRegister record at MBIA (78958). One station, not national accuracy."
        title="Forecast verification"
      />
      <VerificationDesk />
    </div>
  );
}
