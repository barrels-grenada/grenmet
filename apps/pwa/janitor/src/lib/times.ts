// Times the way a cleaner reads them: "2:00 pm", "today", "yesterday". Always
// Grenada's clock (UTC-4 all year), whatever the phone is set to.

import { grenadaDates } from "@/lib/cleaner-api";

const GRENADA_OFFSET_MS = 4 * 60 * 60 * 1000;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "14:00" as "2:00 pm". The space does not break. */
export function clockText(hhmm: string): string {
  const [hours = 0, minutes = 0] = hhmm.split(":").map(Number);
  const half = hours < 12 ? "am" : "pm";
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")}\u00a0${half}`;
}

/** A server time as Grenada's clock: "9:46 am". */
export function timeText(iso: string): string {
  const local = new Date(Date.parse(iso) - GRENADA_OFFSET_MS).toISOString();
  return clockText(local.slice(11, 16));
}

/** "2026-12-07" as "7 December". */
export function dateText(isoDate: string): string {
  const [, month = 1, day = 1] = isoDate.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

/** A server time with its day: "today 9:46 am", "yesterday 1:10 pm", "7 December 6:00 am". */
export function dayTimeText(iso: string, now: Date): string {
  const { today: date } = grenadaDates(new Date(Date.parse(iso)));
  const { today, yesterday } = grenadaDates(now);
  if (date === today) {
    return `today ${timeText(iso)}`;
  }
  if (date === yesterday) {
    return `yesterday ${timeText(iso)}`;
  }
  return `${dateText(date)} ${timeText(iso)}`;
}

/** "By 11:00 am": when the area's next round should be done. Never says late. */
export function byText(
  iso: string,
  now: Date,
  by: "By" | "Next round by" = "By"
): string {
  const text = dayTimeText(iso, now);
  return `${by} ${text.startsWith("today ") ? timeText(iso) : text}`;
}

/** "Since 9:46 am", with the day when it was not today. */
export function sinceText(iso: string, now: Date): string {
  const text = dayTimeText(iso, now);
  return `Since ${text.startsWith("today ") ? timeText(iso) : text}`;
}
