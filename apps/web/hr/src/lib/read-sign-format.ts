/** A moment in Grenada: "3 Mar 2027, 14:05". */
export function grenadaTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Grenada",
  }).format(date);
}

/** Today in Grenada as `YYYY-MM-DD`. */
export function grenadaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "America/Grenada",
    year: "numeric",
  }).format(now);
}

/** "12 of 30 people have confirmed", or nothing for whom the counts are not. */
export function progressWords(
  confirmed: number | null | undefined,
  needed: number | null | undefined
): string {
  if (typeof confirmed !== "number" || typeof needed !== "number") {
    return "You cannot see who has confirmed it";
  }
  if (needed === 0) {
    return "Nobody employed now has to confirm it";
  }
  return `${confirmed} of ${needed} ${needed === 1 ? "person has" : "people have"} confirmed`;
}
