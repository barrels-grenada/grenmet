"use server";

import { revalidatePath } from "next/cache";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  clearDepartmentRuleSet,
  saveDepartmentRuleSet,
  saveOrganisationRuleSet,
} from "@/lib/hr-setup-roster-rules";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isPathSegment } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import { parseRuleSetForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change roster rules in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

type Checked =
  | {
      ok: true;
      accessToken: string;
      organisationId: string;
      departmentId: string;
    }
  | { ok: false; state: SetupFormState };

/**
 * The slug is re-checked against the person's own organisations, and a
 * department id is accepted only if it is one of that organisation's own
 * departments, read from the API now. The form never supplies either.
 */
async function check(
  orgSlug: string,
  departmentId: string,
  data: FormData
): Promise<Checked> {
  const list = `/${orgSlug}/setup/roster-rules`;
  // The id comes from the browser: only a checked one goes into the way back.
  const back = isPathSegment(departmentId) ? `${list}/${departmentId}` : list;
  const { refusal, session } = await requirePageSession(back, data);
  if (refusal) {
    return { ok: false as const, state: error(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { ok: false, state: error(NO_ACCESS) };
  }
  const organisationId = access.organisation.id;
  if (!departmentId) {
    return {
      ok: true,
      accessToken: session.accessToken,
      organisationId,
      departmentId,
    };
  }
  const departments = await loadSetupDepartments(
    session.accessToken,
    organisationId
  );
  if (!departments.ok) {
    return {
      ok: false,
      state: error(
        departments.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS
      ),
    };
  }
  if (!departments.departments.some((item) => item.id === departmentId)) {
    return {
      ok: false,
      state: error("This department is not in this organisation."),
    };
  }
  return {
    ok: true,
    accessToken: session.accessToken,
    organisationId,
    departmentId,
  };
}

/** Save the organisation default (`departmentId` empty) or one department's own rules. */
export async function saveRuleSetAction(
  orgSlug: string,
  departmentId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const checked = await check(orgSlug, departmentId, data);
  if (!checked.ok) {
    return checked.state;
  }
  const parsed = parseRuleSetForm(data);
  if (!parsed.ok) {
    return error(parsed.message);
  }
  const outcome = departmentId
    ? await saveDepartmentRuleSet(
        checked.accessToken,
        departmentId,
        parsed.value
      )
    : await saveOrganisationRuleSet(
        checked.accessToken,
        checked.organisationId,
        parsed.value
      );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "roster rules"));
  }
  revalidatePath(`/${orgSlug}/setup/roster-rules`, "layout");
  return { status: "done", message: "Roster rules saved." };
}

/** Return a department to the organisation's rules. */
export async function clearDepartmentRulesAction(
  orgSlug: string,
  departmentId: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  if (!departmentId) {
    return error("Choose a department.");
  }
  const checked = await check(orgSlug, departmentId, data);
  if (!checked.ok) {
    return checked.state;
  }
  const outcome = await clearDepartmentRuleSet(
    checked.accessToken,
    departmentId
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "roster rules"));
  }
  revalidatePath(`/${orgSlug}/setup/roster-rules`, "layout");
  return {
    status: "done",
    message: "This department now follows the organisation rules.",
  };
}
