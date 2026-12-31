"use server";

import { revalidatePath } from "next/cache";
import { formText } from "@/lib/form-text";
import { confirmReadSign } from "@/lib/hr-read-sign";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

/**
 * "I have read and understood it". The API takes the name from the account and
 * refuses when the document was not opened or has a newer version.
 */
export async function confirmReadSignAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const versionId = formText(data, "version_id");
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/me/read-and-sign`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted" || !isUuid(versionId)) {
    return { status: "error", message: "You cannot confirm this document." };
  }
  if (data.get("understood") !== "on") {
    return {
      status: "error",
      message: "Tick the box to say that you have read and understood it.",
    };
  }
  const outcome = await confirmReadSign(session.accessToken, versionId);
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "confirmation"),
    };
  }
  revalidatePath(`/${orgSlug}/me/read-and-sign`);
  return { status: "done", message: "Confirmed." };
}
