import type {
  PayCalendarPublic,
  PayItemUnit,
  PayLineKind,
  PayLinePublic,
  PayPeriodPublic,
  PayPeriodStatus,
  PayRunKind,
} from "@barrelsgd/api-client";
import { grenadaDay } from "@/lib/approval-time";
import { formatRecordDate } from "@/lib/my-record-format";

export const PERIOD_STATUS: Record<
  PayPeriodStatus,
  {
    label: string;
    variant: "outline" | "secondary" | "solid-warning" | "light-success";
  }
> = {
  OPEN: { label: "Open", variant: "outline" },
  IN_REVIEW: { label: "Awaiting approval", variant: "solid-warning" },
  APPROVED: { label: "Approved", variant: "light-success" },
  EXPORTED: { label: "Exported", variant: "secondary" },
  CLOSED: { label: "Closed", variant: "secondary" },
};

/** The hours of these are approved, so files and payslips can come from them. */
export function isLockedPeriod(status: PayPeriodStatus): boolean {
  return status !== "OPEN" && status !== "IN_REVIEW";
}

export const RUN_LABEL: Record<PayRunKind, string> = {
  REGULAR: "This period",
  ADJUSTMENT: "Corrections to earlier periods",
};

const LINE_KIND_LABEL: Record<PayLineKind, string> = {
  COMPUTED: "Worked out",
  MANUAL: "Entered by hand",
  REVERSAL: "Reversal",
  REPLACEMENT: "Replacement",
};

/** Where a line comes from. Basic pay is worked out too, but not from attendance. */
export function lineOrigin(
  line: Pick<PayLinePublic, "line_kind" | "source_type">
): string {
  return line.line_kind === "COMPUTED" && line.source_type === "attendance"
    ? "From attendance"
    : LINE_KIND_LABEL[line.line_kind];
}

export function periodName(
  period: Pick<PayPeriodPublic, "end_date" | "start_date">
): string {
  return `${formatRecordDate(period.start_date)} to ${formatRecordDate(period.end_date)}`;
}

/** The Grenada day of a moment, in words. */
export function dayOf(moment: string | null | undefined): string | null {
  return moment ? formatRecordDate(grenadaDay(moment)) : null;
}

/** "8.00 hours" or "3"; the API sends quantities as text. */
export function quantityWords(quantity: string, unit: PayItemUnit): string {
  const value = Number(quantity);
  if (quantity.trim() === "" || !Number.isFinite(value)) {
    return quantity;
  }
  return unit === "HOURS" ? `${value.toFixed(2)} hours` : value.toFixed(0);
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * The first day the next period of a calendar would have: the day after its latest
 * one, else the calendar's own first day, else the first of this month. Empty when a
 * fortnightly calendar names no day.
 */
export function suggestStart(
  calendar: Pick<PayCalendarPublic, "anchor_date" | "frequency" | "id">,
  periods: Pick<PayPeriodPublic, "calendar_id" | "end_date">[],
  today: string
): string {
  const ends = periods
    .filter((period) => period.calendar_id === calendar.id)
    .map((period) => period.end_date)
    .sort();
  const latest = ends.at(-1);
  if (latest) {
    return addDays(latest, 1);
  }
  return calendar.frequency === "FORTNIGHTLY"
    ? (calendar.anchor_date ?? "")
    : `${today.slice(0, 7)}-01`;
}

/** What `?done=` says after a change. The address only chooses one of these. */
export const PERIOD_DONE = {
  added: "The line is added.",
  approve:
    "Your approval is recorded. When nobody else has to approve, the hours are locked.",
  close: "The period is closed.",
  compute: "The hours are worked out again from approved attendance.",
  issue: "The pay is approved for issue and the payslips are made.",
  opened: "The pay period is open. Work out the hours next.",
  refresh: "The table states are up to date.",
  removed: "The line is removed.",
  return: "The period is back with the preparer.",
  submit: "The period is sent for approval.",
} as const;
export type PeriodDone = keyof typeof PERIOD_DONE;

export const PAY_FILES = {
  bank: {
    description:
      "Net pay per payslip. Bank account numbers are not kept in Barrels, so that column reads NOT STORED.",
    label: "Bank transfer file (CSV)",
  },
  hours: {
    description:
      "Hours and counts per person, without amounts. The first download marks the period as exported; load this page again to close it.",
    label: "Hours file (CSV)",
  },
  journal: {
    description:
      "Totals per department with your account codes. A code that is not set reads UNMAPPED.",
    label: "Accounts journal (CSV)",
  },
} as const;
export type PayFile = keyof typeof PAY_FILES;

export function isPayFile(value: string): value is PayFile {
  return Object.hasOwn(PAY_FILES, value);
}

/** Why a pay file did not download, as `?file=` on the page its button is on. */
export const PAY_FILE_WORDS = {
  account:
    "Not downloaded: this page was opened for another person than the one who is signed in now, or it is out of date. Check the name at the top, then try again.",
  again: "Download the file with its button on this page.",
  confirm:
    "Not downloaded yet: confirm it's you with the form on this page, then press the button again.",
  refused:
    "Not downloaded: the file is not ready, or payroll files are not open to you in this organisation.",
  "sign-in":
    "Not downloaded: your sign-in has not passed two-step verification. Set it up in your Barrels account security, sign out of Barrels HR and sign in again.",
  unavailable: "We could not make the file just now. Try again in a minute.",
} as const;
export type PayFileReason = keyof typeof PAY_FILE_WORDS;
