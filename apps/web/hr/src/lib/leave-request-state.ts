import type { LeaveRequestPublic, LeaveType } from "@barrelsgd/api-client";
import { leaveTypeSchema } from "@barrelsgd/api-client";

export interface LeaveRequestState {
  message: string;
  status: "idle" | "done" | "error";
}

export const LEAVE_REQUEST_IDLE: LeaveRequestState = {
  message: "",
  status: "idle",
};

/**
 * Leave types this form offers. Professional appointment needs a sub-type the
 * form does not ask for yet, so it stays in the GMS portal for now.
 */
export const FORM_LEAVE_TYPES: LeaveType[] = leaveTypeSchema.options.filter(
  (type) => type !== "PROFESSIONAL_APPOINTMENT"
);

/** Returned or never sent: its author can still change it and send it. */
export function canChangeLeave(request: LeaveRequestPublic): boolean {
  return request.status === "RETURNED" || request.status === "DRAFT";
}

export const NOTE_MAX_LENGTH = 1000;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

function isIsoDate(value: string): boolean {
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
 * The date checks the form can make before sending: both dates present and
 * real, and the end not before the start. Every other rule (balances, notice,
 * working days) is the API's. Returns the message to show, or null.
 */
export function checkLeaveDates(start: string, end: string): string | null {
  if (!(start && end)) {
    return "Enter the first and last day of your leave.";
  }
  if (!(isIsoDate(start) && isIsoDate(end))) {
    return "Enter the dates as real calendar days.";
  }
  if (end < start) {
    return "The last day must be on or after the first day.";
  }
  return null;
}

/**
 * Days requested as typed, or null when left blank. Halves are allowed; the API
 * decides whether the count is acceptable. Returns "invalid" for anything that
 * is not a positive multiple of a half day.
 */
export function parseDaysRequested(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  const days = Number(trimmed);
  if (!Number.isFinite(days) || days <= 0 || !Number.isInteger(days * 2)) {
    return "invalid";
  }
  return days;
}

/** More than this many co-approvers is refused before sending. */
export const MAX_CO_APPROVERS = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** True for a canonical UUID, the form of a signature version and a user ID. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * The co-approvers ticked on the form: each must be a user ID, duplicates are
 * dropped, and the person cannot name themselves. Whether each one is an active
 * employee of the organisation is the API's check. Returns the IDs, or the
 * message to show.
 */
export function parseCoApprovers(
  values: readonly string[],
  selfUserId: string
): { ok: true; userIds: string[] } | { ok: false; message: string } {
  const userIds = [...new Set(values.map((value) => value.trim()))].filter(
    (value) => value !== ""
  );
  if (!userIds.every(isUuid)) {
    return { ok: false, message: "Choose co-approvers from the list." };
  }
  if (userIds.some((id) => id.toLowerCase() === selfUserId.toLowerCase())) {
    return { ok: false, message: "You cannot co-approve your own request." };
  }
  if (userIds.length > MAX_CO_APPROVERS) {
    return {
      ok: false,
      message: `Choose at most ${MAX_CO_APPROVERS} co-approvers.`,
    };
  }
  return { ok: true, userIds };
}
