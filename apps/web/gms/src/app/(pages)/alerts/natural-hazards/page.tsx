import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import {
  EarthquakeList,
  NaturalEventList,
  SpaceWeatherPanel,
} from "@/components/pages/hazard-feeds";

export const metadata = {
  title: "Earthquakes and natural events",
  description:
    "Recent earthquakes, natural events and space weather near Grenada from USGS, NASA and NOAA. External sources, not GMS warnings.",
};

export default function NaturalHazardsPage() {
  return (
    <>
      <PageHeader
        description="Earthquakes, natural events and space weather near Grenada, from outside sources."
        title="Earthquakes and natural events"
      />
      <p className="text-body leading-body text-gm-text-secondary mb-8 lg:mb-12">
        Everything on this page comes from the US Geological Survey, NASA and
        NOAA. It is not a GMS product and not a GMS warning. For official
        information, see{" "}
        <Link
          className="text-gm-blue-ink font-semibold underline"
          href="/alerts"
        >
          alerts in effect
        </Link>{" "}
        and{" "}
        <Link
          className="text-gm-blue-ink font-semibold underline"
          href="/alerts/tsunami"
        >
          tsunami information
        </Link>
        .
      </p>
      <EarthquakeList />
      <NaturalEventList />
      <SpaceWeatherPanel />
    </>
  );
}
