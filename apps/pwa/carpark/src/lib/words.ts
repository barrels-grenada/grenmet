import type { CarparkFullness, CarparkStaffView } from "@barrelsgd/api-client";

/** The four answers, in the order of the buttons. */
export const LEVELS: readonly {
  readonly level: CarparkFullness;
  readonly label: string;
}[] = [
  { level: "spaces", label: "Spaces" },
  { level: "nearly_full", label: "Nearly full" },
  { level: "full", label: "Full" },
  { level: "closed", label: "Closed" },
];

export function levelLabel(level: CarparkFullness): string {
  return LEVELS.find((one) => one.level === level)?.label ?? level;
}

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;

function count(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"} ago`;
}

/** How long ago, in words. A phone clock that runs behind reads as just now. */
export function ago(recordedAt: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(recordedAt)) / MINUTE_MS);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < HOUR_MINUTES) {
    return count(minutes, "minute");
  }
  if (minutes < DAY_MINUTES) {
    return count(Math.floor(minutes / HOUR_MINUTES), "hour");
  }
  return count(Math.floor(minutes / DAY_MINUTES), "day");
}

/** What was recorded last, and whether it still says anything about now. */
export function lastRecord(park: CarparkStaffView, now: number): string {
  if (park.level === null || park.recorded_at === null) {
    return "Nothing recorded yet.";
  }
  const when = ago(park.recorded_at, now);
  return park.is_current
    ? `Recorded ${when}.`
    : `Last recorded: ${levelLabel(park.level).toLowerCase()}, ${when}. Too old to show, so record it again.`;
}
