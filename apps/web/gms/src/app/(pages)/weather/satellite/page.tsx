import Link from "next/link";
import { ModelMap } from "@/components/model-map";
import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";
import { SatelliteImages } from "@/components/pages/satellite-images";
import { wallClockLabel } from "@/lib/clock";
import { fetchPublishedProducts } from "@/lib/products";
import { fetchSatelliteLatest, modelMap } from "@/lib/satellite";
import { latestSynopsis } from "@/lib/weather-pages";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Satellite",
  description: "Cloud and storm systems across the Eastern Caribbean.",
};

/** The pictures, what the forecaster reads in them, and the wind that moves it all. */
export default async function SatellitePage() {
  const [result, forecasts] = await Promise.all([
    fetchSatelliteLatest(),
    fetchPublishedProducts(),
  ]);
  const synopsis =
    forecasts.status === "ok" ? latestSynopsis(forecasts.products) : null;
  const wind = modelMap(result.images, "wind");
  return (
    <>
      <PageHeader
        description="Cloud and storms from the Caribbean to Africa."
        title="Satellite"
      />
      <PageSection>
        <SatelliteImages images={result.images} status={result.status} />
      </PageSection>
      {synopsis && (
        <PageSection heading="What our forecaster says">
          <Prose paragraphs={synopsis.paragraphs} />
          <p className="text-body-sm text-gm-text-secondary leading-body-sm mt-2">
            <Link
              className="text-gm-blue-ink underline underline-offset-4"
              href={`/weather/issued/${synopsis.id}`}
            >
              {synopsis.kindLabel}
            </Link>
            , issued {wallClockLabel(synopsis.issuedAt)} AST
          </p>
        </PageSection>
      )}
      {wind && (
        <PageSection heading="Wind around us" id="wind">
          <ModelMap image={wind} kind="wind" />
        </PageSection>
      )}
    </>
  );
}
