"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { addStaffMember } from "@/lib/hr-staff-add";
import { loadWaitingAccounts } from "@/lib/hr-staff-manage";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot add these accounts to this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

/**
 * Put an account that no organisation has yet on the staff here, and open its record.
 * The account and the grade are looked up again; the form only names them.
 */
export async function addWaitingAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(orgSlug, "staff/waiting", data, NO_ACCESS);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation } = opened;
  const [waiting, grades] = await Promise.all([
    loadWaitingAccounts(accessToken),
    loadOrganisationGrades(accessToken, organisation.id),
  ]);
  if (!(waiting.ok && grades.ok)) {
    const failed =
      (!waiting.ok && waiting.reason === "unavailable") ||
      (!grades.ok && grades.reason === "unavailable");
    return refused(failed ? UNAVAILABLE : NO_ACCESS);
  }
  const personId = formText(data, "person");
  const account = waiting.value.find((item) => item.user_id === personId);
  if (!account) {
    // The list isn't read again here: this answer stands beside the account that would go.
    return refused("This account is not waiting any more.");
  }
  if (formText(data, "version") !== (account.version ?? "")) {
    return refused(
      "This account has changed since the page was opened. Load the page again, then try again."
    );
  }
  const gradeId = formText(data, "grade");
  const grade = grades.grades.find(
    (item) => item.id === gradeId && item.is_active
  );
  if (!grade) {
    return refused("Choose a department and grade.");
  }
  const outcome = await addStaffMember(accessToken, {
    departmentId: grade.department_id,
    email: account.email,
    expectedUserId: account.user_id,
    expectedVersion: account.version ?? undefined,
    firstName: "",
    gradeId: grade.id,
    lastName: "",
    organisationId: organisation.id,
  });
  if (!outcome.ok) {
    // Here too: reading the list again could take the account and this answer away.
    return refused(writeFailureMessage(outcome, "account"));
  }
  revalidatePath(`/${orgSlug}/staff`, "layout");
  redirect(`/${organisation.slug}/staff/${account.user_id}`);
}
