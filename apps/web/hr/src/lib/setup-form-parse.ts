import type { RosterRuleSetUpdate } from "@barrelsgd/api-client";
import type { StaffServiceFields } from "@/lib/hr-setup-baseline";
import type { GradeFields } from "@/lib/hr-setup-grades";
import type { HolidayFields } from "@/lib/hr-setup-holidays";
import type { NotificationFields } from "@/lib/hr-setup-notifications";
import type { ShiftFields } from "@/lib/hr-setup-shifts";
import type { RuleField } from "@/lib/roster-rule-fields";
import { RULE_FIELDS } from "@/lib/roster-rule-fields";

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

const WORK_PATTERNS = ["ROTATION", "WEEKDAYS"] as const;
const WORKER_TYPES = ["SHIFT", "NON_SHIFT"] as const;

function ruleProblem(field: RuleField, raw: string): string | null {
  if (raw === "") {
    return field.optional ? null : `${field.label} is required.`;
  }
  if (field.kind === "time") {
    return TIME.test(raw) ? null : `${field.label} must be a time like 08:00.`;
  }
  const number = Number(raw);
  if (!Number.isFinite(number)) {
    return `${field.label} must be a number.`;
  }
  if (field.kind === "int" && !(Number.isInteger(number) && number >= 1)) {
    return `${field.label} must be a whole number of at least 1.`;
  }
  if (field.kind === "rate" && !(number >= 1 && number <= 10)) {
    return `${field.label} must be between 1 and 10.`;
  }
  if (field.kind === "hours" && !(number >= 0 && number <= 168)) {
    return `${field.label} must be between 0 and 168 hours.`;
  }
  return null;
}

/** The roster rules form. Blank optional limits switch that rule off. */
export function parseRuleSetForm(data: FormData): Parsed<RosterRuleSetUpdate> {
  const workPattern = WORK_PATTERNS.find(
    (v) => v === text(data, "work_pattern")
  );
  const workerType = WORKER_TYPES.find((v) => v === text(data, "worker_type"));
  if (!(workPattern && workerType)) {
    return fail("Choose a work pattern and a kind of staff.");
  }
  const body: Record<string, unknown> = {
    overtime_bands_enabled: checked(data, "overtime_bands_enabled"),
    work_pattern: workPattern,
    worker_type: workerType,
  };
  for (const field of RULE_FIELDS) {
    const raw = text(data, field.key);
    const problem = ruleProblem(field, raw);
    if (problem) {
      return fail(problem);
    }
    if (field.kind === "time") {
      body[field.key] = raw;
    } else {
      body[field.key] = raw === "" ? null : Number(raw);
    }
  }
  if (String(body.saturday_window_start) >= String(body.saturday_window_end)) {
    return fail("The Saturday window must start before it ends.");
  }
  return { ok: true, value: body as unknown as RosterRuleSetUpdate };
}

const EMPLOYMENT_TYPES = [
  "FULL_TIME",
  "PART_TIME",
  "CONTRACT",
  "TEMPORARY",
] as const;

export { EMPLOYMENT_TYPES };

function optionalDate(
  data: FormData,
  key: string,
  label: string
): Parsed<string | null> {
  const value = text(data, key);
  if (!value) {
    return { ok: true, value: null };
  }
  return validDate(value)
    ? { ok: true, value }
    : fail(`${label} is not a valid date.`);
}

/** The staff service details form: dates, employment type and employee number. */
export function parseServiceForm(data: FormData): Parsed<StaffServiceFields> {
  const dates: Record<string, string | null> = {};
  for (const [key, label] of [
    ["start", "Start date"],
    ["continuous", "Continuous service date"],
    ["probationEnd", "Probation end date"],
    ["probationDone", "Probation completed date"],
  ] as const) {
    const parsed = optionalDate(data, key, label);
    if (!parsed.ok) {
      return parsed;
    }
    dates[key] = parsed.value;
  }
  const rawType = text(data, "employmentType");
  const employmentType = rawType
    ? EMPLOYMENT_TYPES.find((v) => v === rawType)
    : null;
  if (employmentType === undefined) {
    return fail("Choose an employment type from the list.");
  }
  const employeeNumber = text(data, "employeeNumber");
  if (employeeNumber.length > 50) {
    return fail("Employee number is up to 50 characters.");
  }
  const source = text(data, "source");
  if (source.length > 500) {
    return fail("Where the dates come from is up to 500 characters.");
  }
  return {
    ok: true,
    value: {
      continuousServiceDate: dates.continuous ?? null,
      employeeNumber: employeeNumber || null,
      employmentType,
      probationCompletedDate: dates.probationDone ?? null,
      probationEndDate: dates.probationEnd ?? null,
      serviceDetailsSource: source || null,
      startDate: dates.start ?? null,
    },
  };
}

const NOTIFICATION_DAYS_MAX = 365;

function wholeDays(raw: string): number[] | null {
  const parts = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  const numbers = parts.map(Number);
  return numbers.every(
    (n) => Number.isInteger(n) && n >= 1 && n <= NOTIFICATION_DAYS_MAX
  )
    ? numbers
    : null;
}

/**
 * One notification's form. `keys` are the timing settings this event has
 * (from the API); only those are read, so a form cannot add a setting.
 */
export function parseNotificationForm(
  data: FormData,
  keys: readonly (
    | "remind_after_days"
    | "escalate_after_days"
    | "expiry_days_before"
  )[],
  emailMutable: boolean
): Parsed<NotificationFields> {
  const title = text(data, "title");
  const body = text(data, "body");
  if (title.length > 200) {
    return fail("The title is up to 200 characters.");
  }
  if (body.length > 2000) {
    return fail("The message is up to 2000 characters.");
  }
  const params: NotificationFields["params"] = {};
  for (const key of keys) {
    const days = wholeDays(text(data, key));
    if (!days) {
      return fail("Use whole days between 1 and 365 for each timing.");
    }
    if (key === "expiry_days_before") {
      params.expiry_days_before = days;
    } else {
      params[key] = days[0];
    }
  }
  return {
    ok: true,
    value: {
      body: body || null,
      emailEnabled: emailMutable ? checked(data, "email") : null,
      enabled: checked(data, "enabled"),
      params,
      recipientRoles: text(data, "roles")
        .split(",")
        .map((role) => role.trim())
        .filter(Boolean),
      title: title || null,
    },
  };
}

export function parseBalanceForm(
  data: FormData
): Parsed<{ balance: number; leaveType: string; reason: string }> {
  const leaveType = text(data, "leaveType");
  const balance = Number(text(data, "balance"));
  const reason = text(data, "reason");
  if (!(leaveType && text(data, "balance") && Number.isFinite(balance))) {
    return fail("Choose a leave type and enter the balance in days.");
  }
  if (balance < 0 || balance > 1000) {
    return fail("The balance is between 0 and 1000 days.");
  }
  if (!reason || reason.length > 200) {
    return fail("Give a reason of up to 200 characters.");
  }
  return { ok: true, value: { balance, leaveType, reason } };
}
