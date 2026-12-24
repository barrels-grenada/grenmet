import { ReadingGrid } from "@/components/home/reading-grid";
import type { ForecastDayData } from "@/lib/forecast-data";
import { dayReadings, showsTableTides } from "@/lib/hero-readings";
import { TIDE_NOTE } from "@/lib/tide-note";

/**
 * The selected forecast day's details under the tabs: seas, swell, sun and
 * tides. Its temperatures, sky, rain chance, wind and the forecaster's words
 * are in the card above. A day with nothing issued shows its sun and tides, which
 * are known, and a dash for the rest: never an invented value.
 */
export function DayPanel({
  day,
  note,
}: {
  day: ForecastDayData;
  /** Extra context, e.g. the national forecast on a place page. */
  note?: string;
}) {
  return (
    <section
      aria-label="Forecast details"
      className="rounded-gm-card bg-gm-scrim grid h-full content-start gap-3 px-4 py-3 sm:py-3 lg:px-5"
    >
      <ReadingGrid className="border-t-0 pt-0" readings={dayReadings(day)} />
      {showsTableTides(day) && (
        <p className="text-caption text-gm-text-inverse/85 leading-caption">
          {TIDE_NOTE}
        </p>
      )}
      {note && note !== day.summary && (
        <p className="text-body-sm text-gm-text-inverse/85 leading-body-sm">
          {note}
        </p>
      )}
    </section>
  );
}
