"use server";

import { revalidatePath } from "next/cache";
import { saveStaffBalance, saveStaffService } from "@/lib/hr-setup-baseline";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { loadOrganisationStaff } from "@/lib/hr-staff";
import { FORM_LEAVE_TYPES } from "@/lib/leave-request-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { parseBalanceForm, parseServiceForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change staff details in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

/**
 * The slug is re-checked and the person must be in this organisation's own
 * staff list, read from the API now. Department, grade and the rest of the
 * record come from that list, never from the form.
 */
async function findStaff(orgSlug: string, userId: string, data: FormData) {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/baseline`,
    data
  );
  if (refusal) {
    return { ok: false as const, state: error(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { ok: false as const, state: error(NO_ACCESS) };
  }
  const staff = await loadOrganisationStaff(
    session.accessToken,
    access.organisation.id
  );
  if (!staff.ok) {
    return {
      ok: false as const,
      state: error(staff.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS),
    };
  }
  const person = staff.staff.find((item) => item.user_id === userId);
  if (!person) {
    return {
      ok: false as const,
      state: error("This person is not in this organisation."),
    };
  }
  return {
    ok: true as const,
    accessToken: session.accessToken,
    organisationId: access.organisation.id,
    person,
  };
}

/** Save a person's service dates, employment type and employee number. */
export async function saveServiceAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const found = await findStaff(orgSlug, userId, data);
  if (!found.ok) {
    return found.state;
  }
  const parsed = parseServiceForm(data);
  if (!parsed.ok) {
    return error(parsed.message);
  }
  const outcome = await saveStaffService(
    found.accessToken,
    found.organisationId,
    found.person,
    parsed.value
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "service details"));
  }
  revalidatePath(`/${orgSlug}/setup/baseline`, "layout");
  return { status: "done", message: "Service details saved." };
}

/** Record an audited leave balance for a person. */
export async function saveBalanceAction(
  orgSlug: string,
  userId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const found = await findStaff(orgSlug, userId, data);
  if (!found.ok) {
    return found.state;
  }
  const parsed = parseBalanceForm(data);
  if (!parsed.ok) {
    return error(parsed.message);
  }
  if (!FORM_LEAVE_TYPES.some((type) => type === parsed.value.leaveType)) {
    return error("Choose a leave type from the list.");
  }
  const outcome = await saveStaffBalance(
    found.accessToken,
    found.person.user_id,
    parsed.value
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "leave balance"));
  }
  revalidatePath(`/${orgSlug}/setup/baseline`, "layout");
  return { status: "done", message: "Leave balance recorded." };
}
