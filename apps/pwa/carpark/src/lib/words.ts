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

/** As long as the server tells a record to visitors. */
const CURRENT_FOR_MS = 2 * HOUR_MINUTES * MINUTE_MS;

/**
 * The level to show as true now, or null. The time is checked here too: without a
 * signal the server's own `is_current` stays as it was.
 */
export function currentLevel(
  park: CarparkStaffView,
  now: number
): CarparkFullness | null {
  return park.is_current &&
    park.recorded_at !== null &&
    now - Date.parse(park.recorded_at) < CURRENT_FOR_MS
    ? park.level
    : null;
}

/** What was recorded last, and whether it still says anything about now. */
export function lastRecord(park: CarparkStaffView, now: number): string {
  if (park.level === null || park.recorded_at === null) {
    return "Nothing recorded yet.";
  }
  const when = ago(park.recorded_at, now);
  return currentLevel(park, now) === null
    ? `Last recorded: ${levelLabel(park.level).toLowerCase()}, ${when}. Too old to show, so record it again.`
    : `Recorded ${when}.`;
}
