import "server-only";
import type { WorkflowInboxItem } from "@barrelsgd/api-client";
import {
  hrGetInboxStatus200Schema,
  hrTakeActionStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/** The key the approve and decline calls need; the page and the link check it too. */
export const LEAVE_APPROVAL_KEY = "workflow.instance.action";

export type LeaveApprovalsLoad =
  | { ok: true; items: WorkflowInboxItem[] }
  /** The API refused the read (no `workflow.instance.view`). Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * Leave requests waiting for the signed-in person in one organisation
 * (`GET /hr/workflows/instances/inbox`). The inbox spans every organisation, so
 * it is narrowed here to requests the API placed in this organisation; one with
 * no organisation is left out, never shown. Oldest first.
 */
export async function loadLeaveApprovals(
  accessToken: string,
  organisationId: string
): Promise<LeaveApprovalsLoad> {
  try {
    const inbox = await authApiFetch(
      getAuthConfig(),
      "/hr/workflows/instances/inbox",
      {
        parse: (payload: unknown) => hrGetInboxStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    const items = inbox.data
      .filter(
        (item) =>
          item.workflow_type === "LEAVE_REQUEST" &&
          item.organisation_id === organisationId
      )
      .sort((a, b) =>
        (a.submitted_at ?? "9999").localeCompare(b.submitted_at ?? "9999")
      );
    return { ok: true, items };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-leave-approvals");
    return { ok: false, reason: "unavailable" };
  }
}

export type LeaveDecision = "APPROVE" | "REJECT";

export type DecisionOutcome =
  | { ok: true }
  /** The API refused with a reason the approver can act on (400, 403, 404, 409). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** Any other failure. Reported without the request's details. */
  | { ok: false; reason: "unavailable" };

const REFUSED = new Set([400, 403, 404, 409]);

/**
 * Approve or decline one leave request (`POST /hr/workflows/instances/{id}/actions`).
 * The step is the one the inbox returned for this person. The API checks
 * `workflow.instance.action` and that the person may act on that step.
 */
export async function decideLeave(
  accessToken: string,
  item: Pick<WorkflowInboxItem, "instance_id" | "step_id">,
  action: LeaveDecision
): Promise<DecisionOutcome> {
  try {
    await authApiFetch(
      getAuthConfig(),
      `/hr/workflows/instances/${encodeURIComponent(item.instance_id)}/actions`,
      {
        parse: (payload: unknown) => hrTakeActionStatus200Schema.parse(payload),
      },
      {
        accessToken,
        method: "POST",
        body: { action, step_id: item.step_id ?? null },
      }
    );
    return { ok: true };
  } catch (error) {
    if (isAuthApiError(error) && REFUSED.has(error.status)) {
      return { ok: false, reason: "refused", message: error.detail };
    }
    // Only the failure goes to Sentry; the requester and dates never do.
    reportError(error, "hr-leave-decision");
    return { ok: false, reason: "unavailable" };
  }
}
