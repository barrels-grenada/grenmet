import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";
import { Provenance } from "@/components/pages/provenance";
import { SatelliteFigure } from "@/components/pages/satellite-images";
import { UnavailableNotice } from "@/components/pages/unavailable-notice";
import { wallClockLabel } from "@/lib/clock";
import { fetchPublishedProducts } from "@/lib/products";
import {
  fetchSatelliteLatest,
  isWebSize,
  satelliteViews,
} from "@/lib/satellite";
import { latestSynopsis } from "@/lib/weather-pages";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Weather synopsis",
  description:
    "The duty forecaster's plain-language summary of the pattern over Grenada.",
};

export default async function SynopsisPage() {
  const [result, { images }] = await Promise.all([
    fetchPublishedProducts(),
    fetchSatelliteLatest(),
  ]);
  const sky = satelliteViews(images).find(isWebSize);
  const synopsis =
    result.status === "ok" ? latestSynopsis(result.products) : null;
  return (
    <>
      <PageHeader
        description="The forecaster's plain-language summary."
        title="Weather synopsis"
      />
      {result.status === "unavailable" && (
        <UnavailableNotice product="The weather synopsis" />
      )}
      {result.status === "ok" && !synopsis && (
        <p
          className="rounded-gm-card border-gm-border text-body-base leading-body-base border p-4"
          role="status"
        >
          No forecast narrative is currently published. Check back after the
          next forecast issue.
        </p>
      )}
      {synopsis && (
        <>
          <PageSection heading="Current situation">
            <Provenance
              kind="forecast"
              source={`GMS ${synopsis.kindLabel}`}
              status="issued"
              time={synopsis.issuedAt}
            />
            <Prose paragraphs={synopsis.paragraphs} />
            <p className="text-body-sm text-gm-text-secondary leading-body-sm mt-4 font-mono">
              From the{" "}
              <Link
                className="hover:text-gm-blue-ink underline underline-offset-4"
                href={`/weather/issued/${synopsis.id}`}
              >
                {synopsis.kindLabel}
              </Link>{" "}
              issued {wallClockLabel(synopsis.issuedAt)} AST
            </p>
          </PageSection>
          {synopsis.watch.length > 0 && (
            <PageSection heading="What to watch">
              <Prose paragraphs={synopsis.watch} />
            </PageSection>
          )}
        </>
      )}
      {sky && (
        <PageSection heading="The sky it describes">
          <SatelliteFigure image={sky} />
          <p className="text-body-sm text-gm-text-secondary leading-body-sm mt-2">
            {sky.attribution}
          </p>
        </PageSection>
      )}
    </>
  );
}
