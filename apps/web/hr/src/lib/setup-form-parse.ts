import type { GradeFields } from "@/lib/hr-setup-grades";
import type { HolidayFields } from "@/lib/hr-setup-holidays";
import type { ShiftFields } from "@/lib/hr-setup-shifts";

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const GRADE_CODE = /^[A-Z0-9_]{1,50}$/u;
const SHIFT_CODE = /^[A-Z0-9_-]{1,10}$/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
export const SHIFT_CATEGORIES = ["WORK", "OFF", "LEAVE", "HOLIDAY"] as const;
export const HOLIDAY_NAME_MAX = 150;

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function checked(data: FormData, key: string): boolean {
  return data.get(key) === "on";
}

function fail<T>(message: string): Parsed<T> {
  return { ok: false, message };
}

/** The grade form. The department is chosen by the caller, never trusted from here. */
export function parseGradeForm(
  data: FormData
): Parsed<Omit<GradeFields, "departmentId">> {
  const code = text(data, "code").toUpperCase();
  if (!GRADE_CODE.test(code)) {
    return fail(
      "Use up to 50 capital letters, numbers or underscores for the grade code."
    );
  }
  const label = text(data, "label");
  if (!label || label.length > 150) {
    return fail("Enter a grade name of up to 150 characters.");
  }
  const rank = Number(text(data, "rank"));
  if (!Number.isInteger(rank) || rank < 1 || rank > 1000) {
    return fail("Rank is a whole number from 1 to 1000.");
  }
  const band = text(data, "band");
  if (band.length > 100) {
    return fail("Establishment band is up to 100 characters.");
  }
  return {
    ok: true,
    value: { band, code, isActive: !checked(data, "inactive"), label, rank },
  };
}

function validDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function parseHolidayForm(data: FormData): Parsed<HolidayFields> {
  const name = text(data, "name");
  if (!name || name.length > HOLIDAY_NAME_MAX) {
    return fail(
      `Enter a holiday name of up to ${HOLIDAY_NAME_MAX} characters.`
    );
  }
  const date = text(data, "date");
  if (!validDate(date)) {
    return fail("Choose a valid date.");
  }
  return {
    ok: true,
    value: {
      date,
      isRecurring: checked(data, "recurring"),
      name,
      needsVerification: checked(data, "verify"),
      source: text(data, "source") || null,
    },
  };
}

export function parseShiftForm(
  data: FormData
): Parsed<ShiftFields & { code: string }> {
  const code = text(data, "code").toUpperCase();
  if (!SHIFT_CODE.test(code)) {
    return fail(
      "Use up to 10 capital letters, numbers, dashes or underscores for the code."
    );
  }
  const label = text(data, "label");
  if (!label || label.length > 120) {
    return fail("Enter a name of up to 120 characters.");
  }
  const category = SHIFT_CATEGORIES.find((c) => c === text(data, "category"));
  if (!category) {
    return fail("Choose a kind of shift.");
  }
  const start = text(data, "start");
  const end = text(data, "end");
  for (const time of [start, end]) {
    if (time && !TIME.test(time)) {
      return fail("Enter times as hours and minutes, for example 06:00.");
    }
  }
  if (category === "WORK" && !(start && end)) {
    return fail("A work shift needs a start and an end time.");
  }
  const breakMinutes = Number(text(data, "break") || "0");
  if (
    !Number.isInteger(breakMinutes) ||
    breakMinutes < 0 ||
    breakMinutes > 240
  ) {
    return fail("The unpaid break is a whole number of minutes, 0 to 240.");
  }
  return {
    ok: true,
    value: {
      breakMinutes,
      category,
      code,
      endTime: end || null,
      endsNextDay: checked(data, "nextday"),
      isActive: !checked(data, "inactive"),
      label,
      previousCategory:
        SHIFT_CATEGORIES.find((c) => c === text(data, "previous_category")) ??
        null,
      startTime: start || null,
    },
  };
}
