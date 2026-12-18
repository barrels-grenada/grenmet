/** The calendar day in Grenada (UTC-4, no daylight saving), as `YYYY-MM-DD`. */
export function grenadaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Grenada",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type ExpiryState = "expired" | "soon" | "current" | "undated";

/** Expired the day after the date; "soon" covers today and the next 30 days. */
export function expiryState(
  date: string | null | undefined,
  today: string
): ExpiryState {
  if (!date) {
    return "undated";
  }
  const days = (Date.parse(date) - Date.parse(today)) / 86_400_000;
  if (!Number.isFinite(days)) {
    return "undated";
  }
  if (days < 0) {
    return "expired";
  }
  return days <= 30 ? "soon" : "current";
}
