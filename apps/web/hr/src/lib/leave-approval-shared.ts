import type { WorkflowInboxItem } from "@barrelsgd/api-client";

/** The key the approve and decline calls need; the page and the sidebar link check it too. */
export const LEAVE_APPROVAL_KEY = "workflow.instance.action";

/** Fixed wording for `?done=`; anything else in the address is ignored. */
export const DONE_NOTICES: Record<string, string> = {
  approved: "Leave approved.",
  declined: "Leave declined.",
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

/** Recording and optional review steps cannot be declined, as in the portal inbox. */
export function canDecline(item: StepFields): boolean {
  return item.purpose !== "RECORDING" && item.is_required !== false;
}

/** The portal's wording for the approve button on this step. */
export function approveLabel(item: StepFields): string {
  if (item.purpose === "RECORDING") {
    return "Mark recorded";
  }
  if (item.purpose === "REVIEW") {
    return "Complete review";
  }
  return "Approve";
}
