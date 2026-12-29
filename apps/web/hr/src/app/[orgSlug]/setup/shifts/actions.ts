"use server";

import { revalidatePath } from "next/cache";
import { createShiftType, updateShiftType } from "@/lib/hr-setup-shifts";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { parseShiftForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change shift types in this organisation.";

/**
 * Add a shift type (`existingCode` empty) or change one. The shift catalogue
 * is shared, so the slug check only proves the person acts from an
 * organisation of theirs; the API decides with `roster.shift_types.manage`. An
 * edit keeps the code from the path, never from the form.
 */
export async function saveShiftAction(
  orgSlug: string,
  existingCode: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/shifts`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const parsed = parseShiftForm(data);
  if (!parsed.ok) {
    return { status: "error", message: parsed.message };
  }
  const { code, ...fields } = parsed.value;
  const outcome = existingCode
    ? await updateShiftType(session.accessToken, existingCode, fields)
    : await createShiftType(session.accessToken, code, fields);
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "shift type"),
    };
  }
  revalidatePath(`/${orgSlug}/setup/shifts`);
  return { status: "done", message: `${outcome.value.label} saved.` };
}
