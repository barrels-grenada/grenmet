import type { SentFields } from "@/lib/sent-fields";

export interface ShiftExchangeState {
  message: string;
  /** What a refused exchange sent, so the page shows it again. */
  sent?: SentFields;
  status: "idle" | "done" | "error";
}

export const SHIFT_EXCHANGE_IDLE: ShiftExchangeState = {
  message: "",
  status: "idle",
};

export const SHIFT_EXCHANGE_REASON_MAX_LENGTH = 1000;
export const SHIFT_CODE_MAX_LENGTH = 10;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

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

/**
 * The check the form can make before sending: both days are real calendar
 * days. Whether the two people work those shifts, rest-day and roster rules
 * are the API's (it accepts temporary exchanges only). Returns the message to
 * show, or null.
 */
export function checkShiftExchangeFields(fields: {
  sourceDate: string;
  targetDate: string;
}): string | null {
  if (!(isIsoDate(fields.sourceDate) && isIsoDate(fields.targetDate))) {
    return "Enter both duty days as real calendar days.";
  }
  return null;
}
