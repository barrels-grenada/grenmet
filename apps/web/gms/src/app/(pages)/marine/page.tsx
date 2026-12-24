import { ModelMap } from "@/components/model-map";
import { PageHeader } from "@/components/page-header";
import { LinkList } from "@/components/pages/link-list";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";
import { SeaToday } from "@/components/pages/sea-today";
import { dayRange, fetchPublicTides, grenadaDay } from "@/lib/almanac";
import { fetchPublishedProducts } from "@/lib/products";
import { fetchSatelliteLatest, modelMap } from "@/lib/satellite";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Marine",
  description:
    "Sea state, swell and wind services for fishers, sailors, ferry operators and ports.",
};

export default async function MarinePage() {
  const now = new Date();
  const [{ images }, forecast, tides] = await Promise.all([
    fetchSatelliteLatest(),
    fetchPublishedProducts("marine-forecast"),
    fetchPublicTides(grenadaDay(now), dayRange(grenadaDay(now), 2)[1] ?? ""),
  ]);
  const waves = modelMap(images, "waves");
  return (
    <>
      <PageHeader
        description="Sea state and swell for fishers, sailors and ports."
        title="Marine"
      />
      <SeaToday
        now={now}
        products={forecast.products}
        status={forecast.status}
        tides={tides.status === "ok" ? tides.tides.events : []}
      />
      {waves && (
        <PageSection heading="Waves around us now">
          <ModelMap image={waves} kind="waves" />
        </PageSection>
      )}
      <PageSection heading="Forecasts and safety">
        <LinkList
          links={[
            {
              name: "Marine forecast",
              href: "/marine/forecast",
              description: "Wind, sea state and swell for Grenada waters",
            },
            {
              name: "Coastal waters forecast",
              href: "/marine/coastal",
              description: "Conditions by zone within 12 nautical miles",
            },
            {
              name: "Wave and swell forecast",
              href: "/marine/wave-swell",
              description: "Significant height, period and direction",
            },
            {
              name: "Small craft alerts and warnings",
              href: "/marine/small-craft",
              description: "Marine alerts and warnings for small vessels",
            },
            {
              name: "Tide information",
              href: "/marine/tides",
              description: "Predicted high and low water",
            },
            {
              name: "Marine safety",
              href: "/marine/safety",
              description: "Staying safe on the water",
            },
          ]}
        />
      </PageSection>
      <PageSection heading="Who this is for">
        <Prose
          paragraphs={[
            "Grenada's marine users span artisanal fishers working from open pirogues, the Carriacou and Petite Martinique ferry services, yacht charter and marina operators, dive operators, and cargo handling at Port Louis and the Grenada Ports Authority.",
            "Each needs a different threshold from the same forecast. A 2-metre sea is routine for a ferry and a stop-work condition for a day's fishing.",
          ]}
        />
      </PageSection>
    </>
  );
}
