import { InfoTable } from "@/components/pages/info-table";
import { dayRange, grenadaDay } from "@/lib/almanac";
import { clock12 } from "@/lib/clock";
import { localDay, localTime, localWeekday } from "@/lib/current-conditions";
import { sunTimes } from "@/lib/sky";

/** Whole minutes, cut like the clock times beside it, so that the three always agree. */
const minuteOf = (time: Date) => Math.floor(time.getTime() / 60_000);

export function SunTimesTable({ now }: { now: Date }) {
  const rows = dayRange(grenadaDay(now), 7).map((day) => {
    const { sunrise, sunset } = sunTimes(day);
    const rise = sunrise.toISOString();
    const minutes = minuteOf(sunset) - minuteOf(sunrise);
    return [
      `${localWeekday(rise)} ${localDay(rise)}`,
      clock12(localTime(rise)),
      clock12(localTime(sunset.toISOString())),
      `${Math.floor(minutes / 60)} h ${minutes % 60} min`,
    ];
  });
  return (
    <div className="tabular-nums">
      <InfoTable
        caption="Sunrise and sunset in Grenada time (AST)"
        headers={["Day", "Sunrise", "Sunset", "Day length"]}
        rows={rows}
      />
      <p className="text-body-sm text-gm-text-secondary leading-body-sm mt-2">
        Times are calculated for Point Salines and are accurate to about a
        minute.
      </p>
    </div>
  );
}
