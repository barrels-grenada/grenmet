import type { AttendanceShiftPublic } from "@barrelsgd/api-client";
import { codeLabel } from "@/lib/my-record-format";

export const BREAK_MAX = 1440;
export const REMARKS_MAX = 500;

const REVIEW: Record<string, string> = {
  APPROVED: "Approved",
  CANCELLED: "Cancelled. You can send it again.",
  PENDING: "Waiting for approval",
  REJECTED: "Not approved. You can change it and send it again.",
  RETURNED: "Returned to you. Change it and send it again.",
};

/** Sent or approved times are only changed by a correction. */
export function isLocked(
  shift: Pick<AttendanceShiftPublic, "review_status">
): boolean {
  return (
    shift.review_status === "PENDING" || shift.review_status === "APPROVED"
  );
}

/** Where a shift stands, in words. */
export function shiftStatus(
  shift: Pick<AttendanceShiftPublic, "arrived_at" | "review_status">
): string {
  if (shift.review_status) {
    return REVIEW[shift.review_status] ?? codeLabel(shift.review_status);
  }
  return shift.arrived_at ? "Saved, not sent" : "Not recorded";
}
