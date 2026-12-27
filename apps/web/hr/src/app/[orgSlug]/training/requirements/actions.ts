"use server";

import { revalidatePath } from "next/cache";
import { formText } from "@/lib/form-text";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import {
  loadTrainingRequirements,
  removeTrainingRequirement,
  saveTrainingRequirement,
} from "@/lib/hr-training";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot set training in this organisation.";
const MAX_MONTHS = 120;

type Opened =
  | { ok: false; refusal: string }
  | {
      accessToken: string;
      ok: true;
      organisation: { id: string; slug: string };
    };

async function openOrganisation(
  orgSlug: string,
  data: FormData
): Promise<Opened> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/training/requirements`,
    data
  );
  if (refusal) {
    return { ok: false, refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  return access.state === "granted"
    ? {
        accessToken: session.accessToken,
        ok: true,
        organisation: access.organisation,
      }
    : { ok: false, refusal: NO_ACCESS };
}

/** The matrix and the records page read the requirements too. */
function refresh(orgSlug: string) {
  revalidatePath(`/${orgSlug}/training`, "layout");
}

/**
 * Require a course for a department, or for one position in it. The API checks
 * that the department is within the caller's scope.
 */
export async function saveRequirementAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const open = await openOrganisation(orgSlug, data);
  if (!open.ok) {
    return { status: "error", message: open.refusal };
  }
  const course = formText(data, "course_name");
  const months = formText(data, "valid_months");
  const count = months ? Number(months) : null;
  if (
    !course ||
    (count !== null &&
      !(Number.isInteger(count) && count >= 1 && count <= MAX_MONTHS))
  ) {
    return {
      status: "error",
      message: `Name the training. The months are a whole number from 1 to ${MAX_MONTHS}, or empty.`,
    };
  }
  const outcome = await saveTrainingRequirement(open.accessToken, {
    organisation_id: open.organisation.id,
    department_id: formText(data, "department_id"),
    position: formText(data, "position") || null,
    course_name: course,
    valid_months: count,
  });
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "required training"),
    };
  }
  refresh(orgSlug);
  return { status: "done", message: `${course} is now required.` };
}

/** Stop requiring a course. Training records are not touched. */
export async function removeRequirementAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const requirementId = formText(data, "requirement_id");
  const open = await openOrganisation(orgSlug, data);
  if (!open.ok) {
    return { status: "error", message: open.refusal };
  }
  if (!isUuid(requirementId)) {
    return { status: "error", message: NO_ACCESS };
  }
  // The API decides in the requirement's own organisation, so an id from another
  // organisation of the same person would otherwise be ended there.
  const listed = await loadTrainingRequirements(
    open.accessToken,
    open.organisation.id
  );
  if (!listed.ok && listed.reason === "unavailable") {
    return {
      status: "error",
      message: "We could not check this training just now. Try again.",
    };
  }
  if (!(listed.ok && listed.value.data.some((r) => r.id === requirementId))) {
    return {
      status: "error",
      message: "We could not find this required training in this organisation.",
    };
  }
  const outcome = await removeTrainingRequirement(
    open.accessToken,
    requirementId
  );
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "required training"),
    };
  }
  refresh(orgSlug);
  return { status: "done", message: "No longer required." };
}
