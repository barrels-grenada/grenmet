const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Grenada" });
const TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "long",
  timeZone: "America/Grenada",
});

/** The Grenada day (`YYYY-MM-DD`) of a moment. */
export function grenadaDay(moment: string): string {
  const date = new Date(moment);
  return Number.isNaN(date.getTime()) ? moment : DAY.format(date);
}

/** A moment in Grenada, or "not recorded". */
export function grenadaTime(moment: string | null | undefined): string {
  return moment ? TIME.format(new Date(moment)) : "not recorded";
}
