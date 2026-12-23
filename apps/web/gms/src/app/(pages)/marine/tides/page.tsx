import { ArrowDownToLineIcon, ArrowUpToLineIcon } from "lucide-react";
import { Measure } from "@/components/measure";
import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";
import { TideNow } from "@/components/pages/tide-now";
import type { TidesResult } from "@/lib/almanac";
import {
  dayBefore,
  dayRange,
  fetchPublicTides,
  grenadaDay,
  TIDE_DAYS,
} from "@/lib/almanac";
import { clock12 } from "@/lib/clock";
import { localDay, localTime, localWeekday } from "@/lib/current-conditions";

export const metadata = {
  title: "Tide information",
  description:
    "Predicted high and low tides for Prickly Bay, Grenada, for the next seven days. Provisional, not for navigation.",
};

/** Headings and the Grenada date of one day, from its `YYYY-MM-DD`. */
function dayHeading(day: string) {
  const noon = `${day}T12:00:00-04:00`;
  return `${localWeekday(noon)} ${localDay(noon)}`;
}

/**
 * The predicted tides, day by day. An unreadable table says so; a readable one
 * with no events in the window says there are no predictions. Never a blank.
 */
function TideTables({ days, result }: { days: string[]; result: TidesResult }) {
  if (result.status === "unavailable")
    return (
      <p className="text-gm-heading font-semibold" role="status">
        Tide predictions cannot be retrieved right now. Check again later.
      </p>
    );
  const { events } = result.tides;
  const byDay = days.map((day) => ({
    day,
    events: events.filter((event) => event.time_local.startsWith(day)),
  }));
  if (byDay.every((entry) => entry.events.length === 0))
    return (
      <p className="text-gm-text-secondary">
        No predictions available for these dates.
      </p>
    );
  return (
    <ul className="divide-gm-border border-gm-border divide-y border-y">
      {byDay
        .filter((entry) => entry.events.length > 0)
        .map(({ day, events: dayEvents }) => (
          <li className="py-2.5 md:flex md:items-center md:gap-6" key={day}>
            <h3 className="text-body text-gm-heading leading-body mb-1 font-bold md:mb-0 md:w-24">
              {dayHeading(day)}
            </h3>
            {/* Four turns at most stand on one line, so a week fits a phone. */}
            <ol className="grid flex-1 grid-cols-4 gap-2">
              {dayEvents.map((event) => {
                const isHigh = event.event_type === "HIGH";
                const Arrow = isHigh ? ArrowUpToLineIcon : ArrowDownToLineIcon;
                return (
                  <li
                    className="text-body-sm leading-body-sm flex flex-col tabular-nums"
                    key={event.time_utc}
                  >
                    <span className="text-gm-heading font-semibold whitespace-nowrap">
                      {clock12(localTime(event.time_local))}
                    </span>
                    <span className="text-gm-text-secondary flex items-center gap-1 whitespace-nowrap">
                      <Arrow
                        aria-hidden="true"
                        className={`size-3.5 shrink-0 ${isHigh ? "text-gm-blue-ink" : ""}`}
                      />
                      <span className="sr-only">{isHigh ? "High" : "Low"}</span>
                      <Measure
                        measure={{
                          low: event.height_m_mllw,
                          places: 1,
                          quantity: "height",
                        }}
                      />
                    </span>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
    </ul>
  );
}

export default async function TidesPage() {
  const now = new Date();
  const first = grenadaDay(now);
  const days = dayRange(first, TIDE_DAYS);
  const result = await fetchPublicTides(dayBefore(first), days.at(-1) ?? first);
  return (
    <>
      <PageHeader
        description="Predicted high and low water at Prickly Bay for the next seven days."
        title="Tide information"
      />
      <PageSection heading="Next seven days">
        {result.status === "ok" && (
          <TideNow events={result.tides.events} now={now} />
        )}
        <p className="text-gm-heading mb-1 font-semibold" role="note">
          Predicted tides for Prickly Bay. Provisional, not for navigation.
        </p>
        {result.status === "ok" ? (
          <p className="text-gm-text-secondary text-body-sm leading-body-sm mb-4">
            <span className="font-semibold">Heights:</span> measured from mean
            lower low water (MLLW), a provisional datum.
            {" · "}
            <span className="font-semibold">Times:</span> Grenada time
            (UTC−04:00)
          </p>
        ) : null}
        <TideTables days={days} result={result} />
      </PageSection>
      <PageSection heading="Tides around Grenada">
        <Prose
          paragraphs={[
            "Grenada has a small tidal range — typically well under a metre between high and low water. Tide alone rarely causes flooding here.",
            "The risk comes from combination: a high spring tide arriving alongside storm surge and heavy rainfall can push water into low-lying parts of St. George's that any one of those alone would not reach.",
          ]}
        />
      </PageSection>
    </>
  );
}
