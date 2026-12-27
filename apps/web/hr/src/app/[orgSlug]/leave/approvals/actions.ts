"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { LeaveDecision } from "@/lib/hr-leave-approvals";
import { decideLeave, loadLeaveApprovals } from "@/lib/hr-leave-approvals";
import { canDecline } from "@/lib/leave-approval-shared";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot decide leave in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_FOUND =
  "This request is no longer waiting for you. Refresh the page to see what is.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

/**
 * Approve or decline one leave request. The slug is re-checked and the request
 * must be one of this organisation's own, read from the inbox now; the step
 * comes from that read, never from the form. The API decides whether the
 * person may act (`workflow.instance.action` and the step's own rules).
 */
export async function decideLeaveAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/leave/approvals`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const decision = data.get("decision");
  if (decision !== "APPROVE" && decision !== "REJECT") {
    return error("Choose approve or decline.");
  }
  const load = await loadLeaveApprovals(
    session.accessToken,
    access.organisation.id
  );
  if (!load.ok) {
    return error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const instanceId = data.get("instance_id");
  const item = load.items.find((entry) => entry.instance_id === instanceId);
  if (!item) {
    return error(NOT_FOUND);
  }
  const action: LeaveDecision = decision;
  if (action === "REJECT" && !canDecline(item)) {
    return error("This step cannot be declined.");
  }
  const outcome = await decideLeave(session.accessToken, item, action);
  if (!outcome.ok) {
    return error(outcome.reason === "refused" ? outcome.message : UNAVAILABLE);
  }
  revalidatePath(`/${orgSlug}/leave/approvals`);
  revalidatePath(`/${orgSlug}`);
  // The row is gone after this, so the confirmation rides on the address.
  redirect(
    `/${orgSlug}/leave/approvals?done=${action === "APPROVE" ? "approved" : "declined"}` as Route
  );
}
