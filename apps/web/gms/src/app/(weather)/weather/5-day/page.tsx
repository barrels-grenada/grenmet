import { UmbrellaIcon, WindIcon } from "lucide-react";
import { HomeSection } from "@/components/home/home-section";
import { HomeSections } from "@/components/home/home-sections";
import { WeatherSurface } from "@/components/home/weather-surface";
import { Provenance } from "@/components/pages/provenance";
import { dayRange, grenadaDay } from "@/lib/almanac";
import type { ForecastDayData } from "@/lib/forecast-data";
import { weatherFromForecast } from "@/lib/forecast-selection";
import { isIssued } from "@/lib/hero-readings";
import { defaultLocation } from "@/lib/locations";
import { fetchPublicForecast } from "@/lib/products";
import { forecastRows, hasIssuedForecast } from "@/lib/weather-pages";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Next 5 days",
  description:
    "Tonight and the next four days for Grenada, Carriacou and Petite Martinique.",
};

/** One short row a day: when, how warm, what to expect, then wind and rain. */
function DayRows({ days }: { days: readonly ForecastDayData[] }) {
  return (
    <ol className="divide-gm-border border-gm-border divide-y border-y">
      {forecastRows(days).map(
        ([day, outlook, high, low, wind, rain], index) => (
          <li
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 py-2.5 lg:grid-cols-[8rem_minmax(0,1fr)_auto_14rem]"
            key={days[index]?.date}
          >
            <h3 className="text-body-base leading-body-base text-gm-heading font-bold">
              {day}
            </h3>
            <p className="text-body-base leading-body-base tabular-nums lg:order-3">
              <span className="sr-only">High </span>
              <b className="text-gm-heading">{high}</b>
              <span aria-hidden="true"> / </span>
              <span className="sr-only">, low </span>
              {low}
            </p>
            <p className="text-body leading-body col-span-2 lg:order-2 lg:col-span-1">
              {outlook}
            </p>
            <p className="text-body-sm leading-body-sm text-gm-text-secondary col-span-2 flex flex-wrap gap-x-4 lg:order-4 lg:col-span-1 lg:flex-col">
              <span className="flex items-center gap-1.5">
                <WindIcon
                  aria-hidden="true"
                  className="text-gm-sky-ink size-4"
                />
                <span className="sr-only">Wind</span> {wind}
              </span>
              <span className="flex items-center gap-1.5">
                <UmbrellaIcon
                  aria-hidden="true"
                  className="text-gm-sky-ink size-4"
                />
                Rain chance: {rain}
              </span>
            </p>
          </li>
        )
      )}
    </ol>
  );
}

/**
 * The home page, opened on tomorrow, with the five days side by side under the
 * hero (owner, 23 Dec 2026). The hero itself says when there is no forecast.
 */
export default async function FiveDayPage() {
  const forecast = await fetchPublicForecast();
  const days = forecast ? weatherFromForecast(forecast).days : [];
  const issuedAt = forecast?.periods[0]?.source?.issued_at;
  const [, tomorrow] = dayRange(grenadaDay(new Date()), 2);
  return (
    <>
      <WeatherSurface location={defaultLocation()} selected={tomorrow} />
      {hasIssuedForecast(days) && (
        <HomeSection kicker="Day by day" title="Next 5 days">
          {issuedAt && (
            <Provenance
              kind="forecast"
              source="GMS forecast"
              status="issued"
              time={issuedAt}
              validTo={days[0]?.validTo ?? undefined}
            />
          )}
          <DayRows days={days.filter(isIssued)} />
        </HomeSection>
      )}
      <HomeSections />
    </>
  );
}
