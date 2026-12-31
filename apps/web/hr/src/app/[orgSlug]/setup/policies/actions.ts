"use server";

import { revalidatePath } from "next/cache";
import {
  loadApprovalPolicies,
  saveApprovalPolicy,
} from "@/lib/hr-setup-policies";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import {
  confirmStepUp,
  parseStepUpCode,
  STEP_UP_MESSAGES,
} from "@/lib/hr-step-up";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change approval policies in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_FOUND = "This policy is not in this organisation.";
const NEEDS_CODE =
  "Allowing people to approve their own requests, or one person to approve at several stages, needs a current authenticator code. Enter it and save again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Save one approval policy. The slug is re-checked and the key must be one of
 * this organisation's own policies, read from the API now. Both flags come from
 * the checkboxes (an unticked box is absent). The API decides who may change
 * them and whether a weaker setting needs `hr.approval_policy.weaken` and a
 * fresh step-up; a code typed here is checked first on this session, never kept.
 */
export async function savePolicyAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/policies`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const load = await loadApprovalPolicies(
    session.accessToken,
    access.organisation.id
  );
  if (!load.ok) {
    return error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const policy = load.policies.find((item) => item.key === text(data, "key"));
  if (!policy) {
    return error(NOT_FOUND);
  }
  if (text(data, "code")) {
    const code = parseStepUpCode(data);
    const result = code
      ? await confirmStepUp(session.accessToken, code, "other_admin")
      : "malformed";
    if (result !== "verified") {
      return error(STEP_UP_MESSAGES[result]);
    }
  }
  const outcome = await saveApprovalPolicy(session.accessToken, policy.key, {
    allowSelfApproval: data.get("self") === "on",
    requireDistinctApprovers: data.get("distinct") === "on",
  });
  if (!outcome.ok) {
    return error(
      outcome.reason === "step-up"
        ? NEEDS_CODE
        : writeFailureMessage(outcome, "policy")
    );
  }
  revalidatePath(`/${orgSlug}/setup/policies`);
  return { status: "done", message: "Policy saved." };
}
