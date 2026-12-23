import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { PlaceholderNotice } from "@/components/pages/placeholder-notice";
import { Prose } from "@/components/pages/prose";

export const metadata = {
  title: "Weather records",
  description: "The hottest, wettest and windiest days on record in Grenada.",
};

export default function RecordsPage() {
  return (
    <>
      <PageHeader
        description="Hottest, wettest and windiest on record."
        title="Weather records"
      />
      <PlaceholderNotice product="The records table" />
      <PageSection heading="Which records">
        <Prose
          paragraphs={[
            "For the station at Maurice Bishop International Airport: the highest and the lowest temperature, the wettest day and the strongest gust, each with its date.",
          ]}
        />
      </PageSection>
      <PageSection heading="How records are kept">
        <Prose
          paragraphs={[
            "A record only counts if it was measured by a standard, calibrated instrument at an official station. Records are checked by GMS before they are confirmed, and a longer, unbroken station history makes them more meaningful.",
          ]}
        />
      </PageSection>
    </>
  );
}
