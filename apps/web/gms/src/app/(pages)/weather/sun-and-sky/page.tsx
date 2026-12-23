import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { PlaceholderNotice } from "@/components/pages/placeholder-notice";
import { Prose } from "@/components/pages/prose";
import { SunTimesTable } from "@/components/pages/sun-times-table";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sun and moon",
  description:
    "Sunrise, sunset and day length for the next seven days in Grenada.",
};

export default function AlmanacPage() {
  return (
    <>
      <PageHeader description={metadata.description} title="Sun and moon" />
      <PageSection>
        <SunTimesTable now={new Date()} />
      </PageSection>
      <PlaceholderNotice compact product="Moon phases" />
      <PageSection heading="Why these times barely move here">
        <Prose
          paragraphs={[
            "Grenada sits close to 12°N, so day length varies only about an hour across the whole year — from roughly 11 hours 30 minutes at the December solstice to 12 hours 50 minutes in June. There is no long summer evening and no dark winter afternoon.",
            "Twilight is also short at this latitude. The sun drops almost vertically, so the gap between sunset and full darkness is around 20 minutes of civil twilight — useful to know if you are on the water and planning to be back before dark.",
          ]}
        />
      </PageSection>
    </>
  );
}
