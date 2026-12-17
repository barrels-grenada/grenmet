const HOUR_MS = 3_600_000;

/** The lengths a snooze may have. The form sends the key; the server works out the end time. */
export const SNOOZE_DURATIONS = [
  { hours: 1, label: "1 hour" },
  { hours: 4, label: "4 hours" },
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
] as const;

export const SNOOZE_REASON_MAX = 300;
export const SNOOZE_ENTITY_TYPE_MAX = 60;
export const SNOOZE_ENTITY_ID_MAX = 100;

/** The end time for a duration the list allows, or null for anything else. */
export function snoozeEnd(value: string, now: Date): Date | null {
  const found = SNOOZE_DURATIONS.find((item) => String(item.hours) === value);
  return found ? new Date(now.getTime() + found.hours * HOUR_MS) : null;
}
