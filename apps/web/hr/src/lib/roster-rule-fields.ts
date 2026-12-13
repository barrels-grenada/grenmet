import type { RosterRuleSetPublic } from "@barrelsgd/api-client";

export type RuleFieldKind = "hours" | "int" | "rate" | "time";

export type RuleFieldKey = Exclude<
  keyof RosterRuleSetPublic,
  | "department_id"
  | "organisation_id"
  | "overtime_bands_enabled"
  | "source"
  | "updated_at"
  | "updated_by_user_id"
  | "work_pattern"
  | "worker_type"
>;

export interface RuleField {
  key: RuleFieldKey;
  kind: RuleFieldKind;
  label: string;
  /** Empty switches the rule off; a required field must be filled. */
  optional: boolean;
}

export interface RuleGroup {
  description: string;
  fields: readonly RuleField[];
  title: string;
}

/** Every numeric or time roster rule value, grouped as the confirmed rules are. */
export const RULE_GROUPS: readonly RuleGroup[] = [
  {
    title: "Consecutive shifts",
    description:
      "Rotation staff: at most this many shifts in a row, then this many days off.",
    fields: [
      {
        key: "max_consecutive_shifts",
        label: "Most shifts in a row",
        kind: "int",
        optional: true,
      },
      {
        key: "min_days_off_after_run",
        label: "Days off after that run",
        kind: "int",
        optional: true,
      },
    ],
  },
  {
    title: "Hours",
    description: "Weeks run Sunday to Saturday.",
    fields: [
      {
        key: "shift_daily_hours",
        label: "Shift workers: hours a day",
        kind: "hours",
        optional: true,
      },
      {
        key: "shift_weekly_hours",
        label: "Shift workers: hours a week",
        kind: "hours",
        optional: true,
      },
      {
        key: "non_shift_daily_hours",
        label: "Non-shift staff: hours a day",
        kind: "hours",
        optional: true,
      },
      {
        key: "non_shift_weekly_hours",
        label: "Non-shift staff: hours a week",
        kind: "hours",
        optional: true,
      },
    ],
  },
  {
    title: "Weekends",
    description:
      "In every run of this many weekends: one full weekend off, plus one other Saturday and one other Sunday off.",
    fields: [
      {
        key: "weekend_window_weeks",
        label: "Weekends in each check",
        kind: "int",
        optional: true,
      },
    ],
  },
  {
    title: "Notice",
    description:
      "Changes to a published roster for a date sooner than this are warned.",
    fields: [
      {
        key: "notice_days",
        label: "Days of notice",
        kind: "int",
        optional: true,
      },
    ],
  },
  {
    title: "Overtime rate bands",
    description:
      "Overtime hours are counted at these rates on attendance and timesheets. Hours only; no pay is calculated.",
    fields: [
      {
        key: "weekday_first_hours",
        label: "Weekday: first hours",
        kind: "hours",
        optional: false,
      },
      {
        key: "weekday_first_rate",
        label: "Weekday: rate for those hours",
        kind: "rate",
        optional: false,
      },
      {
        key: "weekday_after_rate",
        label: "Weekday: rate after",
        kind: "rate",
        optional: false,
      },
      {
        key: "saturday_window_start",
        label: "Saturday window starts",
        kind: "time",
        optional: false,
      },
      {
        key: "saturday_window_end",
        label: "Saturday window ends",
        kind: "time",
        optional: false,
      },
      {
        key: "saturday_window_rate",
        label: "Saturday: rate inside the window",
        kind: "rate",
        optional: false,
      },
      {
        key: "saturday_after_rate",
        label: "Saturday: rate outside it",
        kind: "rate",
        optional: false,
      },
      {
        key: "rest_day_first_hours",
        label: "Sunday, holiday or day off: first hours",
        kind: "hours",
        optional: false,
      },
      {
        key: "rest_day_first_rate",
        label: "Sunday, holiday or day off: rate for those hours",
        kind: "rate",
        optional: false,
      },
      {
        key: "rest_day_after_rate",
        label: "Sunday, holiday or day off: rate after",
        kind: "rate",
        optional: false,
      },
      {
        key: "after_midnight_rate",
        label: "After midnight: lowest rate",
        kind: "rate",
        optional: false,
      },
    ],
  },
];

export const RULE_FIELDS: readonly RuleField[] = RULE_GROUPS.flatMap(
  (group) => group.fields
);

const DECIMAL = /^\d+\.\d+$/u;

/** The API sends decimals as "8.00"; the form shows "8". */
export function displayRuleValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const text = String(value);
  return DECIMAL.test(text) ? String(Number(text)) : text;
}
