import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { PublishedProducts } from "@/components/pages/published-products";
import { SatelliteFigure } from "@/components/pages/satellite-images";
import {
  fetchSatelliteLatest,
  isWebSize,
  satelliteViews,
} from "@/lib/satellite";

export const metadata = {
  title: "Tropical Weather Outlook",
  description:
    "Tropical waves, storms and hurricanes in the Atlantic, and what they mean for Grenada.",
};
export const dynamic = "force-dynamic";

/** What we expect, then the ocean it is about. */
export default async function TropicalWeatherOutlookPage() {
  const { images } = await fetchSatelliteLatest();
  const atlantic = satelliteViews(images).find(isWebSize);
  return (
    <>
      <PageHeader
        description="Tropical systems that could affect us in the next seven days."
        title="Tropical Weather Outlook"
      />
      <PageSection>
        <PublishedProducts kinds={["outlook"]} />
      </PageSection>
      {atlantic && (
        <PageSection heading="The tropical Atlantic now">
          <SatelliteFigure image={atlantic} />
          <p className="text-body-sm text-gm-text-secondary leading-body-sm mt-2">
            {atlantic.attribution}
          </p>
        </PageSection>
      )}
    </>
  );
}
