import type { WorkflowInboxItem, WorkflowType } from "@barrelsgd/api-client";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";

/** The key every decision needs; the page and the sidebar link check it too. */
export const APPROVAL_KEY = "workflow.instance.action";

/** Either key lets a person look at the phone punches; the API decides about each. */
export const PUNCH_KEYS = [
  "attendance.punches.approve",
  "attendance.punches.reject",
];

/** The longest note the API takes with a decision, or with a rule that is set aside. */
export const NOTE_MAX = 1000;
/** The shortest reason the API takes for saving in spite of a roster rule. */
export const RULE_REASON_MIN = 3;
export const PUNCH_REASON_MAX = 500;

/** Fixed wording for `?done=`; anything else in the address is ignored. */
export const DONE_NOTICES: Record<string, string> = {
  approved: "Approved.",
  declined: "Declined.",
  marked: "Marked as done.",
  "punch-approved": "The punch counts as attendance now.",
  "punch-rejected": "The punch was rejected.",
  returned: "Returned to its author.",
};

/** The notice in `?done=`, only if it is one of ours. */
export function doneNotice(
  value: string | string[] | undefined
): string | null {
  return typeof value === "string" && Object.hasOwn(DONE_NOTICES, value)
    ? (DONE_NOTICES[value] ?? null)
    : null;
}

type StepFields = Pick<WorkflowInboxItem, "is_required" | "purpose">;

/** Recording and optional review steps can only be marked done, never declined or returned. */
export function canDecline(item: StepFields): boolean {
  return item.purpose !== "RECORDING" && item.is_required !== false;
}

const REVIEW_KEYS = {
  APPROVE: "timesheet.approve",
  REJECT: "timesheet.review.reject",
  RETURN: "timesheet.review.return",
};
const HOURS = new Set(["attendance", "attendance_correction", "timesheet"]);

/**
 * Whether a button for this decision is worth showing: hours have a key of their own
 * for each one, unless the person is named on the step. A hint only, the API decides.
 */
export function offersDecision(
  item: StepFields & Pick<WorkflowInboxItem, "entity_type" | "step_is_named">,
  decision: keyof typeof REVIEW_KEYS,
  keys: ReadonlySet<string>
): boolean {
  if (decision !== "APPROVE" && !canDecline(item)) {
    return false;
  }
  const needsKey =
    decision === "APPROVE"
      ? item.entity_type === "timesheet" &&
        item.is_required !== false &&
        (item.purpose ?? "APPROVAL") === "APPROVAL"
      : HOURS.has(item.entity_type);
  return item.step_is_named || !needsKey || keys.has(REVIEW_KEYS[decision]);
}

/** The wording of the approve button on this step. */
export function approveLabel(item: StepFields): string {
  if (item.purpose === "RECORDING") {
    return "Mark recorded";
  }
  if (item.purpose === "REVIEW") {
    return "Complete review";
  }
  return "Approve";
}

const KIND_LABELS: Record<WorkflowType, string> = {
  ABSENTEE_REPORT: "Absentee report",
  LEAVE_REQUEST: "Leave",
  PARKING_PERMIT: "Parking permit",
  PAYROLL_RUN: "Payroll inputs",
  SHIFT_SWAP: "Shift exchange",
  STATUS_REPORT: "Daily status report",
  TIMESHEET: "Timesheet",
};

function kindOf(item: WorkflowInboxItem): string {
  if (item.entity_type === "attendance") {
    return "Attendance";
  }
  if (item.entity_type === "attendance_correction") {
    return "Attendance correction";
  }
  if (item.workflow_type === "LEAVE_REQUEST" && item.leave_type) {
    return codeLabel(item.leave_type);
  }
  return KIND_LABELS[item.workflow_type] ?? codeLabel(item.workflow_type);
}

/** "Vacation for Test Person", "Timesheet from Test Person". */
export function describeRequest(item: WorkflowInboxItem): string {
  const who = item.requester_name?.trim() || "a colleague";
  const joined = item.workflow_type === "LEAVE_REQUEST" ? "for" : "from";
  return `${kindOf(item)} ${joined} ${who}`;
}

function daysWords(days: string | null | undefined): string | null {
  if (!days) {
    return null;
  }
  const value = Number(days);
  if (value === 0.5) {
    return "half a day";
  }
  return `${Number.isFinite(value) ? value : days} ${value === 1 ? "day" : "days"}`;
}

/** The dates and length of a leave request; empty for every other kind. */
export function requestDates(item: WorkflowInboxItem): string {
  const parts: string[] = [];
  if (item.starts_on && item.ends_on) {
    parts.push(
      item.starts_on === item.ends_on
        ? formatRecordDate(item.starts_on)
        : `${formatRecordDate(item.starts_on)} to ${formatRecordDate(item.ends_on)}`
    );
  }
  const days = daysWords(item.days);
  if (days) {
    parts.push(days);
  }
  return parts.join(" · ");
}

/** What the person is asked for on this step, when it is not a plain approval. */
export function stepWords(item: WorkflowInboxItem): string | null {
  if (item.purpose === "RECORDING") {
    return "For you to record";
  }
  if (item.step_is_named) {
    return "You were named to decide";
  }
  const label = item.label?.trim();
  return label && label !== "Approval" ? label : null;
}

/** Payroll needs the two-step check and is decided on its own page. */
export function isPayroll(item: Pick<WorkflowInboxItem, "entity_type">) {
  return item.entity_type === "pay_period";
}
