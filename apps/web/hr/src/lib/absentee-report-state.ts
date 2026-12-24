import type { AbsenceReason } from "@barrelsgd/api-client";
import { absenceReasonSchema } from "@barrelsgd/api-client";
import type { SentFields } from "@/lib/sent-fields";

export interface AbsenteeReportState {
  message: string;
  /** What a refused report sent, so the page shows it again. */
  sent?: SentFields;
  status: "idle" | "done" | "error";
}

export const ABSENTEE_REPORT_IDLE: AbsenteeReportState = {
  message: "",
  status: "idle",
};

export const ABSENTEE_REASONS: readonly AbsenceReason[] =
  absenceReasonSchema.options;

/** Reasons the paper form shows as a tick list. */
export const ABSENTEE_REASON_LABELS: Record<AbsenceReason, string> = {
  UNCERTIFIED_SICK: "Uncertified sick",
  ILLNESS_ON_JOB: "Illness on the job",
  ILLNESS_FAMILY_MEMBER: "Illness (family member)",
  TIME_OFF: "Time off",
  OTHER: "Other",
};

export const ABSENTEE_NOTES_MAX_LENGTH = 1000;
export const CONTACT_METHOD_MAX_LENGTH = 50;
export const SHIFT_CODE_MAX_LENGTH = 10;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

/** True for a real calendar day written YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

/** True for a 24-hour HH:MM time, the shape the API accepts. */
export function isClockTime(value: string): boolean {
  return CLOCK_TIME.test(value);
}

/**
 * The checks the form can make before sending: a real date and clock times in
 * order. Whether the person may file, whether the reason needs a note and every
 * other rule is the API's. Returns the message to show, or null.
 */
export function checkAbsenteeFields(fields: {
  endTime: string;
  reportDate: string;
  startTime: string;
}): string | null {
  if (!isIsoDate(fields.reportDate)) {
    return "Enter the day of the absence as a real calendar day.";
  }
  for (const time of [fields.startTime, fields.endTime]) {
    if (time !== "" && !isClockTime(time)) {
      return "Enter times as hours and minutes, for example 08:30.";
    }
  }
  if (
    fields.startTime &&
    fields.endTime &&
    fields.endTime <= fields.startTime
  ) {
    return "The end time must be after the start time.";
  }
  return null;
}
