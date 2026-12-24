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

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;

function count(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"} ago`;
}

/** How long ago, in words. */
export function ago(ageMs: number): string {
  const minutes = Math.floor(ageMs / MINUTE_MS);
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
 * A car park and when this phone heard of it. The server says how old the record was
 * then; the phone only counts on from there, so a wrong clock does no harm.
 */
export interface HeardCarPark extends CarparkStaffView {
  readonly heardAt: number;
}

function ageOf(park: HeardCarPark, now: number): number {
  return (park.age_seconds ?? 0) * SECOND_MS + Math.max(0, now - park.heardAt);
}

/**
 * The level to show as true now, or null. The age is checked here too: without a
 * signal the server's own `is_current` stays as it was.
 */
export function currentLevel(
  park: HeardCarPark,
  now: number
): CarparkFullness | null {
  return park.is_current && ageOf(park, now) < CURRENT_FOR_MS
    ? park.level
    : null;
}

/** What was recorded last, and whether it still says anything about now. */
export function lastRecord(park: HeardCarPark, now: number): string {
  if (park.level === null) {
    return "Nothing recorded yet.";
  }
  const when = ago(ageOf(park, now));
  return currentLevel(park, now) === null
    ? `Last recorded: ${levelLabel(park.level).toLowerCase()}, ${when}. That is too old to show.`
    : `Recorded ${when}.`;
}
