"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { PUNCH_REASON_MAX } from "@/lib/approval-shared";
import {
  approvePunch,
  loadWaitingPunches,
  rejectPunch,
} from "@/lib/hr-punch-approvals";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot review phone punches in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

/**
 * Approve or reject one phone punch. It must wait in this organisation now; the API
 * decides whether this person may review it, and never lets anybody review their own.
 */
export async function decidePunchAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(
    orgSlug,
    "approvals/punches",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation } = opened;
  const decision = formText(data, "decision");
  if (decision !== "APPROVE" && decision !== "REJECT") {
    return refused("Choose approve or reject.");
  }
  const reason = formText(data, "reason");
  if (decision === "REJECT" && !(reason && reason.length <= PUNCH_REASON_MAX)) {
    return refused(
      `Give a reason of up to ${PUNCH_REASON_MAX} characters, so the employee knows why.`
    );
  }
  const load = await loadWaitingPunches(accessToken, organisation.id);
  if (!load.ok) {
    return refused(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const punchId = formText(data, "punch_id");
  if (!load.value.punches.some(({ id }) => id === punchId)) {
    return refused(
      "This punch is no longer waiting for you. Refresh the page to see what is."
    );
  }
  const outcome =
    decision === "APPROVE"
      ? await approvePunch(accessToken, punchId)
      : await rejectPunch(accessToken, punchId, reason);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "punch"));
  }
  const page = `/${organisation.slug}/approvals/punches`;
  revalidatePath(page);
  redirect(
    `${page}?done=punch-${decision === "APPROVE" ? "approved" : "rejected"}` as Route
  );
}
