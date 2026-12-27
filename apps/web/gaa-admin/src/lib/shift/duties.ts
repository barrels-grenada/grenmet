import type { ShiftDuty, TafIssueTime } from "@barrelsgd/api-client";
import type { ProductKind } from "@barrelsgd/gms/products";

/**
 * What each Met Office shift owes. The forecasts here are the usual ones: they
 * count until an administrator changes them on `/handover/duties` (the setting
 * `shift_duties` of the API). Observations and TAFs follow the clock, and belong to
 * the shift that works then. The rules that read it are in `shift-status.ts`. The
 * hours of the shifts are a setting: the roster's shift list in HR Setup. Without
 * it the pages say so, and guess nothing.
 *
 * A forecast names its shift, because one can be due exactly at a change of shift.
 *
 * Times are Grenada time (UTC-4 all year), "HH:MM".
 */

export type ShiftKey = "morning" | "evening" | "night";

export interface ShiftSetting {
  /** Code of the shift in the roster's shift list. */
  code: string;
  key: ShiftKey;
  title: string;
}

export const SHIFTS: readonly ShiftSetting[] = [
  { code: "M", key: "morning", title: "Morning shift" },
  { code: "E", key: "evening", title: "Evening shift" },
  { code: "N", key: "night", title: "Night shift" },
];

interface DutyBase {
  /** Minutes after `time` before the duty counts as late. */
  graceMinutes?: number;
  time: string;
}

export interface ProductDuty extends DutyBase {
  kind: ProductKind;
  /** First and last day of the year it is owed, "MM-DD", both included. */
  season?: { from: string; to: string };
  shift: ShiftKey;
  type: "product";
}

/** The routine TAF that may go out from `time`. */
export interface TafDuty extends DutyBase {
  /** It should be out this long before its validity starts. */
  dueHours: 1 | 2;
  /** Its validity starts this long after `time`. */
  leadHours: 1 | 2;
  type: "taf";
}

export interface ObservationDuty extends DutyBase {
  type: "observation";
}

export type Duty = ObservationDuty | ProductDuty | TafDuty;

/** The same grace as the "forecast overdue" notice of the API. */
export const DEFAULT_GRACE_MINUTES = 15;

/**
 * Off while TAFs are issued outside this system: a TAF that is not found is
 * then "not recorded here" and never "late". Turn it on with the TAF desk, and let
 * "Next issues" on the home page count the TAFs issued there then.
 */
export const TAFS_ARE_ISSUED_HERE = false;

/**
 * How long after it is due a report may still be on its way before it counts as
 * late: the time to send it, and the time until aviationweather.gov shows it.
 */
export const REPORT_GRACE_MINUTES = {
  METAR: 20,
  // It has no fixed time, and we look every ten minutes.
  SPECI: 30,
  TAF: 30,
} as const;
/** A report recorded as sent has to be seen there within this time. */
export const REPORT_ARRIVES_MINUTES = 30;

const HURRICANE_SEASON = { from: "06-01", to: "11-30" };

const USUAL_FORECASTS: readonly ProductDuty[] = [
  { kind: "morning", shift: "morning", time: "07:00", type: "product" },
  {
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "morning",
    time: "08:00",
    type: "product",
  },
  { kind: "midday", shift: "morning", time: "12:00", type: "product" },

  {
    graceMinutes: 30,
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "evening",
    time: "14:00",
    type: "product",
  },
  { kind: "evening", shift: "evening", time: "18:00", type: "product" },
  {
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "evening",
    time: "20:00",
    type: "product",
  },

  {
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "night",
    time: "02:00",
    type: "product",
  },
  { kind: "marine-forecast", shift: "night", time: "05:00", type: "product" },
];

const OBSERVATIONS = Array.from(
  { length: 24 },
  (_, hour): ObservationDuty => ({
    time: `${String(hour).padStart(2, "0")}:00`,
    type: "observation",
  })
);

/** The usual forecasts as the API writes them, to start a change from. */
export const USUAL_SETTING: readonly ShiftDuty[] = USUAL_FORECASTS.map(
  (duty) => ({
    grace_minutes: duty.graceMinutes ?? DEFAULT_GRACE_MINUTES,
    kind: duty.kind as ShiftDuty["kind"],
    season_from: duty.season?.from ?? null,
    season_to: duty.season?.to ?? null,
    shift: duty.shift,
    time: duty.time,
  })
);

/** The forecasts an office saved, as duties. */
export function forecastsOf(saved: readonly ShiftDuty[]): ProductDuty[] {
  return saved.map((duty) => ({
    graceMinutes: duty.grace_minutes,
    kind: duty.kind,
    season:
      duty.season_from && duty.season_to
        ? { from: duty.season_from, to: duty.season_to }
        : undefined,
    shift: duty.shift,
    time: duty.time,
    type: "product",
  }));
}

/** From when each TAF may go out, for the two times an office can choose. */
const TWO_HOURS_BEFORE = ["12:00", "18:00", "00:00", "06:00"];
const ONE_HOUR_BEFORE = ["07:00", "13:00", "19:00", "01:00"];

const tafs = (
  times: readonly string[],
  leadHours: 1 | 2,
  dueHours: 1 | 2
): TafDuty[] =>
  times.map((time) => ({ dueHours, leadHours, time, type: "taf" }));

/**
 * The TAF setting of the TAF desk. While it is undecided a TAF may go out from two
 * hours before its validity and is not late until one hour before.
 */
const TAF_DUTIES: Record<TafIssueTime, readonly TafDuty[]> = {
  one_hour: tafs(ONE_HOUR_BEFORE, 1, 1),
  two_hours: tafs(TWO_HOURS_BEFORE, 2, 2),
  undecided: tafs(TWO_HOURS_BEFORE, 2, 1),
};

/** Every duty of a day. `saved` are the forecasts of the office; null: the usual ones. */
export function dutiesFor(
  issueTime: TafIssueTime,
  saved: readonly ShiftDuty[] | null = null
): readonly Duty[] {
  return [
    ...(saved ? forecastsOf(saved) : USUAL_FORECASTS),
    ...OBSERVATIONS,
    ...TAF_DUTIES[issueTime],
  ];
}

/** Who a shift calls when an instrument fails. A role, never a name. */
export const INSTRUMENT_CONTACT =
  "Instrument fault: call an instrument technician. The roster says who is on call.";
