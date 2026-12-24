import type { ProductKind } from "@barrelsgd/gms/products";

/**
 * What each Met Office shift owes, as settings: change a duty here and nowhere
 * else. The rules that read it are in `shift-status.ts`. The hours of a shift
 * are not here: they come from the roster's shift list (HR Setup), and
 * `FALLBACK_HOURS` counts only while that list cannot be read.
 *
 * Every duty names its shift instead of following from the shift hours,
 * because some fall exactly on a change of shift: the 14:00 observation is the
 * morning's, the 14:00 outlook the evening's, and 06:00 the night's.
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

export const FALLBACK_HOURS: Record<ShiftKey, { end: string; start: string }> =
  {
    morning: { end: "14:00", start: "05:30" },
    evening: { end: "22:30", start: "14:00" },
    night: { end: "06:00", start: "22:30" },
  };

interface DutyBase {
  /** Minutes after `time` before the duty counts as late. */
  graceMinutes?: number;
  shift: ShiftKey;
  time: string;
}

export interface ProductDuty extends DutyBase {
  kind: ProductKind;
  /** First and last day of the year it is owed, "MM-DD", both included. */
  season?: { from: string; to: string };
  type: "product";
}

/** The routine TAF due at `time`; its validity starts `TAF_LEAD_HOURS` later. */
export interface TafDuty extends DutyBase {
  type: "taf";
}

export interface ObservationDuty extends DutyBase {
  type: "observation";
}

export type Duty = ObservationDuty | ProductDuty | TafDuty;

/** The same grace as the "forecast overdue" notice of the API. */
export const DEFAULT_GRACE_MINUTES = 15;
export const TAF_LEAD_HOURS = 2;

/**
 * Off while TAFs are issued outside this system: a TAF that is not found is
 * then "not recorded here" and never "late". Turn it on with the TAF desk.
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

const observations = (
  shift: ShiftKey,
  hours: readonly number[]
): ObservationDuty[] =>
  hours.map((hour) => ({
    shift,
    time: `${String(hour).padStart(2, "0")}:00`,
    type: "observation",
  }));

export const DUTIES: readonly Duty[] = [
  { kind: "morning", shift: "morning", time: "07:00", type: "product" },
  {
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "morning",
    time: "08:00",
    type: "product",
  },
  { kind: "midday", shift: "morning", time: "12:00", type: "product" },
  { shift: "morning", time: "12:00", type: "taf" },
  ...observations("morning", [7, 8, 9, 10, 11, 12, 13, 14]),

  {
    graceMinutes: 30,
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "evening",
    time: "14:00",
    type: "product",
  },
  { kind: "evening", shift: "evening", time: "18:00", type: "product" },
  { shift: "evening", time: "18:00", type: "taf" },
  {
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "evening",
    time: "20:00",
    type: "product",
  },
  ...observations("evening", [15, 16, 17, 18, 19, 20, 21, 22]),

  { shift: "night", time: "00:00", type: "taf" },
  {
    kind: "outlook",
    season: HURRICANE_SEASON,
    shift: "night",
    time: "02:00",
    type: "product",
  },
  { kind: "marine-forecast", shift: "night", time: "05:00", type: "product" },
  { shift: "night", time: "06:00", type: "taf" },
  ...observations("night", [23, 0, 1, 2, 3, 4, 5, 6]),
];

/** Who a shift calls when an instrument fails. A role, never a name. */
export const INSTRUMENT_CONTACT =
  "Instrument fault: call an instrument technician. The roster says who is on call.";
