import { type SwapType, swapTypeSchema } from "@barrelsgd/api-client";

export interface ShiftExchangeState {
  message: string;
  status: "idle" | "done" | "error";
}

export const SHIFT_EXCHANGE_IDLE: ShiftExchangeState = {
  message: "",
  status: "idle",
};

export const SWAP_TYPES: readonly SwapType[] = swapTypeSchema.options;

export const SWAP_TYPE_LABELS: Record<SwapType, string> = {
  TEMPORARY: "Temporary (swap back later)",
  PERMANENT: "Permanent",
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
 * The checks the form can make before sending: both days are real calendar
 * days, the optional dates are real when given, and a restoration day is not
 * before the day the exchange takes effect. Whether the two people really work
 * those shifts, rest-day and roster rules are the API's. Returns the message to
 * show, or null.
 */
export function checkShiftExchangeFields(fields: {
  effectiveDate: string;
  restorationDate: string;
  sourceDate: string;
  targetDate: string;
}): string | null {
  if (!(isIsoDate(fields.sourceDate) && isIsoDate(fields.targetDate))) {
    return "Enter both duty days as real calendar days.";
  }
  for (const optional of [fields.effectiveDate, fields.restorationDate]) {
    if (optional !== "" && !isIsoDate(optional)) {
      return "Enter the effective and restoration days as real calendar days.";
    }
  }
  if (
    fields.effectiveDate &&
    fields.restorationDate &&
    fields.restorationDate < fields.effectiveDate
  ) {
    return "The restoration day cannot be before the effective day.";
  }
  return null;
}
