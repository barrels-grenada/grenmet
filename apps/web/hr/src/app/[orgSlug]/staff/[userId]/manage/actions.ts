"use server";

import { revalidatePath } from "next/cache";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import {
  loadOrganisationGrades,
  loadOrganisationStaff,
  loadStaffRecord,
} from "@/lib/hr-staff";
import { addStaffMember } from "@/lib/hr-staff-add";
import type { StaffEditOutcome } from "@/lib/hr-staff-edit";
import { endStaffAccess, saveSupervisor } from "@/lib/hr-staff-manage";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";
import { supervisorChoices } from "@/lib/staff-choices";

const NO_ACCESS = "You cannot change staff in this organisation.";
const CHANGED =
  "This person's details have changed since the page was opened. Load the page again, then try again.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const CONSOLE =
  "This person has a role that opens the Barrels admin console. End that role there first.";

/** The person, read again from the organisation of the slug: a foreign id is refused. */
async function openPerson(orgSlug: string, userId: string, data: FormData) {
  const opened = await openAction(
    orgSlug,
    `staff/${encodeURIComponent(userId)}/manage`,
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened;
  }
  const load = await loadStaffRecord(
    opened.accessToken,
    opened.organisation.id,
    userId
  );
  return load.ok
    ? { ...opened, member: load.record }
    : {
        ok: false as const,
        state: refused(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS),
      };
}

/** Whether the form comes from a page that is older than the record as it is now. */
function outOfDate(data: FormData, version: string | null | undefined) {
  return formText(data, "version") !== (version ?? "");
}

function finish(orgSlug: string, outcome: StaffEditOutcome): SetupFormState {
  // Also after a refusal: the page can be older than what is stored.
  revalidatePath(`/${orgSlug}/staff`, "layout");
  if (outcome.ok) {
    return { message: outcome.value.message, status: "done" };
  }
  return refused(
    outcome.reason === "step-up"
      ? CONSOLE
      : writeFailureMessage(outcome, "staff record")
  );
}

/** Approve somebody who asked for staff access here, in the chosen job. */
export async function approveStaffAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openPerson(orgSlug, userId, data);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, member, organisation } = opened;
  if (!member.registration_pending) {
    return refused("This person has staff access already.");
  }
  if (outOfDate(data, member.version)) {
    return refused(CHANGED);
  }
  const grades = await loadOrganisationGrades(accessToken, organisation.id);
  if (!grades.ok) {
    return refused(grades.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const chosen = formText(data, "grade");
  const grade = grades.grades.find(
    (item) => item.id === chosen && item.is_active
  );
  if (!grade) {
    return refused("Choose a department and grade.");
  }
  const outcome = await addStaffMember(accessToken, {
    departmentId: grade.department_id,
    email: member.email,
    expectedUserId: member.user_id,
    expectedVersion: member.version ?? undefined,
    firstName: "",
    gradeId: grade.id,
    lastName: "",
    organisationId: organisation.id,
  });
  return finish(
    orgSlug,
    outcome.ok
      ? { ok: true, value: { message: outcome.result.message } }
      : outcome
  );
}

/** Save the supervisor and the note about the mailbox. */
export async function saveSupervisorAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openPerson(orgSlug, userId, data);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, member, organisation } = opened;
  if (outOfDate(data, member.version)) {
    return refused(CHANGED);
  }
  const supervisorId = formText(data, "supervisor");
  if (supervisorId) {
    const staff = await loadOrganisationStaff(accessToken, organisation.id);
    if (!staff.ok) {
      return refused(staff.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
    }
    const allowed = supervisorChoices(member, staff.staff);
    if (!allowed.some((person) => person.id === supervisorId)) {
      return refused("Choose a supervisor from the list.");
    }
  }
  return finish(
    orgSlug,
    await saveSupervisor(accessToken, organisation.id, member, {
      mailboxReady: data.get("mailbox") === "on",
      supervisorId,
      version: formText(data, "version"),
    })
  );
}

/** End the staff access of somebody who leaves. */
export async function endAccessAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openPerson(orgSlug, userId, data);
  if (!opened.ok) {
    return opened.state;
  }
  if (data.get("sure") !== "on") {
    return refused("Tick the box first. Nothing has changed.");
  }
  return finish(
    orgSlug,
    await endStaffAccess(opened.accessToken, opened.member.user_id)
  );
}
