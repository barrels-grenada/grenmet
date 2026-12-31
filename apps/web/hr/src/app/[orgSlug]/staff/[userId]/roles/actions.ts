"use server";

import { revalidatePath } from "next/cache";
import { confirmJobRoles } from "@/lib/hr-job-roles";
import { loadStaffRecord } from "@/lib/hr-staff";
import { confirmedMessage, parseConfirmForm } from "@/lib/job-roles-form";
import type { JobRolesState } from "@/lib/job-roles-state";
import { writeWithCode } from "@/lib/job-roles-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";

const NO_ACCESS = "You cannot change roles in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const VERIFY_FIRST =
  "Nothing was changed. This person has not confirmed their email address yet, so they can only have ordinary staff access. Confirm these roles when they have signed in once.";
const NOTHING = "Tick at least one role to give or take away.";

/**
 * Give and take away the ticked roles of a person's job. The person must be on this
 * organisation's staff, read now. The API works the proposal out again and refuses
 * it as a whole when the job, a role or the list changed since the page was read.
 */
export async function confirmJobRolesAction(
  orgSlug: string,
  userId: string,
  previous: JobRolesState,
  data: FormData
): Promise<JobRolesState> {
  const answer = (
    status: "done" | "error",
    message: string
  ): JobRolesState => ({
    attempt: previous.attempt + 1,
    message,
    status,
  });
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/staff/${userId}/roles`,
    data
  );
  if (refusal) {
    return answer("error", refusal);
  }
  const { accessToken } = session;
  const access = await resolveOrganisationAccess(accessToken, orgSlug);
  if (access.state !== "granted") {
    return answer("error", NO_ACCESS);
  }
  const load = await loadStaffRecord(
    accessToken,
    access.organisation.id,
    userId
  );
  if (!load.ok) {
    return answer(
      "error",
      load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS
    );
  }
  const input = parseConfirmForm(data);
  if (
    (input.add_role_ids ?? []).length === 0 &&
    (input.remove_assignment_ids ?? []).length === 0
  ) {
    return answer("error", NOTHING);
  }
  const result = await writeWithCode(accessToken, data, "roles", () =>
    confirmJobRoles(accessToken, load.record.user_id, input)
  );
  if (result.ok || result.stale) {
    revalidatePath(`/${orgSlug}/staff`, "layout");
  }
  return result.ok
    ? answer("done", confirmedMessage(result.value.added, result.value.removed))
    : answer(
        "error",
        result.message.includes("email_verification_required")
          ? VERIFY_FIRST
          : result.message
      );
}
