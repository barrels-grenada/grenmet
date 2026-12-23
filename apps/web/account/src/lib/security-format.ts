// Display helpers for the security pages (dates, relative times, password age).

import { formatDate as formatLongDate } from "@/lib/format-date";

/** "1 December 2026", read in the Grenada time zone like the rest of the app. */
function formatDate(value: string): string {
  return formatLongDate(value, "America/Grenada");
}

const RELATIVE_UNITS: ReadonlyArray<
  readonly [Intl.RelativeTimeFormatUnit, number]
> = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** "5 minutes ago", "yesterday"; anything under a minute is "just now". */
export function formatRelative(
  value: string,
  now: number = Date.now()
): string {
  const elapsed = new Date(value).getTime() - now;
  const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(elapsed) >= size) {
      return format.format(Math.round(elapsed / size), unit);
    }
  }
  return "just now";
}

export function describePasswordAge(
  changedAt: string | null | undefined,
  now: number = Date.now()
): string {
  if (!changedAt) return "No change recorded yet.";
  return `Last changed ${formatRelative(changedAt, now)} (${formatDate(changedAt)}).`;
}
