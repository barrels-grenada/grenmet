const CLOCK = /^(\d{1,2})[:.](\d{2})\s*([ap])?\.?\s*m?\.?$/iu;

/**
 * "17:42" or "5:42" as "5:42 p.m." for the homepage, which uses a.m./p.m.
 * (owner, 29 Oct 2026): hero card, moon card, live posts and desk cards, and
 * public product pages since 10 Nov 2026. The hero's day tabs keep the 24-hour
 * clock.
 * Forecasters type sun times without a.m. or p.m., so `afternoon` reads an
 * hour before noon as the afternoon (a sunset typed "5:42"). Text that is not
 * a clock time comes back unchanged.
 */
export function clock12(text: string, { afternoon = false } = {}): string {
  const match = CLOCK.exec(text.trim());
  if (!match) return text;
  let hour = Number(match[1]);
  const minutes = match[2];
  const suffix = match[3]?.toLowerCase();
  if (suffix === "p" && hour < 12) hour += 12;
  else if (suffix === "a" && hour === 12) hour = 0;
  else if (!suffix && afternoon && hour < 12) hour += 12;
  if (hour > 23) return text;
  return `${hour % 12 || 12}:${minutes} ${hour < 12 ? "a.m." : "p.m."}`;
}

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  day: "numeric",
  month: "short",
});
const CLOCK_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  hour: "2-digit",
  minute: "2-digit",
});
const GRENADA_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Grenada",
});

/**
 * When a post was published, in Grenada time: "Today at 8:36 a.m.",
 * "Yesterday at 7:00 p.m." or "27 Oct at 7:00 p.m.". The date is always
 * shown for anything older than yesterday, so a live post never reads as if
 * it were from today.
 */
export function postedLabel(iso: string, now = new Date()): string {
  const when = new Date(iso);
  const day = GRENADA_DAY.format(when);
  const yesterday = new Date(now.getTime() - 86_400_000);
  let prefix = SHORT_DATE.format(when);
  if (day === GRENADA_DAY.format(now)) prefix = "Today";
  else if (day === GRENADA_DAY.format(yesterday)) prefix = "Yesterday";
  return `${prefix} at ${clock12(CLOCK_FORMAT.format(when))}`;
}

/**
 * "Today" or "Tomorrow" when a calendar date (`YYYY-MM-DD`) is that day in
 * Grenada at `now`, else null. Never by position in a list: until the 07:00
 * issue a forecast still starts with the day before.
 */
export function relativeDay(
  date: string,
  now = new Date()
): "Today" | "Tomorrow" | null {
  if (date === GRENADA_DAY.format(now)) return "Today";
  const next = new Date(now.getTime() + 86_400_000);
  return date === GRENADA_DAY.format(next) ? "Tomorrow" : null;
}

const FULL_DATE = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  day: "numeric",
  month: "short",
  year: "numeric",
});

/**
 * An archive time in Grenada, never relative: "10 Nov 2026 at 6:24 p.m. AST".
 * For issued products, where "Today" would go stale. An unreadable time comes
 * back as given.
 */
export function stampLabel(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso;
  return `${FULL_DATE.format(when)} at ${clock12(CLOCK_FORMAT.format(when))} AST`;
}

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/u;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}/u;
const DATE_STYLES = {
  day: { weekday: "short", month: "short" },
  full: { weekday: "long", month: "long", year: "numeric" },
  withinYear: { weekday: "long", month: "long" },
  title: { month: "long", year: "numeric" },
} as const;

/** Format only the calendar date. The local hour never enters a Date. */
export function wallDateLabel(
  local: string,
  style: keyof typeof DATE_STYLES
): string {
  const date = CALENDAR_DATE.exec(local.trim())?.[0];
  if (!date) return "";
  const calendar = Date.parse(date);
  if (Number.isNaN(calendar)) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    ...DATE_STYLES[style],
    day: "numeric",
  })
    .format(calendar)
    .replace(",", "");
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * A Grenada wall-clock time as products store it ("2026-11-10T07:00") in
 * words: "10 Nov 2026, 7:00 a.m.". No time-zone conversion: the value is
 * already Grenada time. Anything else comes back with the T spaced out.
 */
export function wallClockLabel(
  local: string,
  style?: "full" | "withinYear"
): string {
  const match = WALL_CLOCK.exec(local.trim());
  if (!match) return local.replace("T", " ");
  const [, year, month, day, hour, minute] = match;
  const name = MONTH_SHORT[Number(month) - 1];
  if (!name) return local.replace("T", " ");
  const date = style
    ? wallDateLabel(local, style)
    : `${Number(day)} ${name} ${year}`;
  if (!date) return local.replace("T", " ");
  return `${date}, ${clock12(`${hour}:${minute}`)}`;
}
