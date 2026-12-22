const GRENADA_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Grenada",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today's date in Grenada as numbers and as `YYYY-MM-DD`. */
export function grenadaToday(now: Date) {
  const iso = GRENADA_DATE.format(now);
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = iso
    .split("-")
    .map(Number);
  return { iso, year, month, day };
}
