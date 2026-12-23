import { PageHeader } from "@/components/page-header";
import { Checklist } from "@/components/pages/checklist";
import { PageSection } from "@/components/pages/page-section";
import { PlaceholderNotice } from "@/components/pages/placeholder-notice";
import { Prose } from "@/components/pages/prose";

export const metadata = {
  title: "Forecast accuracy",
  description: "How well GMS forecasts verify against what actually happened.",
};

export default function PerformancePage() {
  return (
    <>
      <PageHeader
        description="How well our forecasts verify."
        title="Forecast accuracy"
      />
      <PlaceholderNotice product="Forecast verification" />
      <PageSection heading="What we will publish">
        <Checklist
          items={[
            "Maximum temperature: the share of days within 1 °C.",
            "Rain or no rain: the share of days we had it right.",
            "Alerts: how long before the impact they were issued.",
          ]}
        />
      </PageSection>
      <PageSection heading="How we measure it">
        <Prose
          paragraphs={[
            "Every forecast is compared with what the stations actually recorded: the temperature, whether it rained, and how much. For alerts, we look at whether they were issued early enough to act on and whether the hazard happened.",
            "We publish these results because a forecast service should be accountable, and because the numbers show where we are improving.",
          ]}
        />
      </PageSection>
    </>
  );
}
