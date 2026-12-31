/** Grenada is UTC-4 all year (no daylight saving). */
export const GRENADA_OFFSET = 4 * 3_600_000;

/** "Thu 24 Dec" in Grenada. */
export function grenadaDate(at: Date): string {
  return new Date(at.getTime() - GRENADA_OFFSET)
    .toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      weekday: "short",
    })
    .replace(",", "");
}

/** "HH:MM" in Grenada. */
export function grenadaClock(at: Date): string {
  return new Date(at.getTime() - GRENADA_OFFSET).toISOString().slice(11, 16);
}
