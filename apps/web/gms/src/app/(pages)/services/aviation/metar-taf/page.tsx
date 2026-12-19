import { PageHeader } from "@/components/page-header";
import { AerodromeReports } from "@/components/pages/aerodrome-reports";
import { InfoTable } from "@/components/pages/info-table";
import { PageSection } from "@/components/pages/page-section";
import { PlaceholderNotice } from "@/components/pages/placeholder-notice";
import { Prose } from "@/components/pages/prose";
import { UnavailableNotice } from "@/components/pages/unavailable-notice";
import { fetchAerodromeWeather } from "@/lib/aerodrome-weather";

export const metadata = {
  title: "METAR and TAF",
  description:
    "Current aerodrome observations and terminal forecasts for Grenada.",
};

export default async function MetarTafPage() {
  const { status, weather } = await fetchAerodromeWeather();
  const hasReport = weather !== null && (weather.metar || weather.taf);
  return (
    <>
      <PageHeader
        description="Current observations and terminal forecasts."
        title="METAR and TAF"
      />
      {status === "unavailable" && (
        <UnavailableNotice product="The bulletins on this page" />
      )}
      {status === "ok" && !hasReport && (
        <PlaceholderNotice product="The bulletins on this page" />
      )}
      {weather && hasReport && (
        <PageSection heading="Maurice Bishop International now">
          <AerodromeReports weather={weather} />
        </PageSection>
      )}
      <PageSection heading="Reading a METAR">
        <InfoTable
          headers={["Group", "Example", "Meaning"]}
          monoColumns={[1]}
          rows={[
            ["Station", "TGPY", "Maurice Bishop International"],
            ["Time", "061600Z", "6th of the month, 16:00 UTC"],
            ["Wind", "06012KT", "From 060°, 12 knots"],
            ["Visibility", "9999", "10 km or more"],
            [
              "Cloud",
              "FEW018 SCT100",
              "Few at 1800 ft, scattered at 10 000 ft",
            ],
            ["Temperature", "28/23", "28 °C, dew point 23 °C"],
            ["Pressure", "Q1013", "QNH 1013 hPa"],
            ["Trend", "NOSIG", "No significant change expected"],
          ]}
        />
      </PageSection>
      <PageSection heading="Issue schedule">
        <Prose
          paragraphs={[
            "METAR is issued hourly. SPECI is issued whenever conditions change beyond defined thresholds between routine observations — a wind shift, a visibility drop, the onset of thunderstorms.",
            "TAF for TGPY is issued every six hours and covers the period stated in the bulletin, with amendments whenever the forecast no longer reflects expected conditions.",
          ]}
        />
      </PageSection>
    </>
  );
}
