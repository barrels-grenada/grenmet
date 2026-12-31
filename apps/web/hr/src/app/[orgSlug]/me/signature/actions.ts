"use server";

import { revalidatePath } from "next/cache";
import {
  deleteMySignature,
  loadMySignature,
  saveMySignature,
} from "@/lib/hr-my-signature";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";
import { signatureProblem } from "@/lib/signature-image";

const NO_ACCESS = "You cannot save a signature in this organisation.";

const CHANGED =
  "Your saved signature has changed since this page was opened. Nothing has changed. Refresh the page to see it first.";

/**
 * Why this page is no longer current, or null: another tab may have saved a newer
 * signature. `shown_version` is the one the page showed, empty for none.
 */
async function outdated(accessToken: string, data: FormData) {
  const now = await loadMySignature(accessToken);
  if (!now.ok) {
    return "We could not check your saved signature just now. Try again.";
  }
  return (now.signature?.version ?? "") === data.get("shown_version")
    ? null
    : CHANGED;
}

/** Save the signed-in person's own signature. The API takes no user id, so it is nobody else's. */
export async function saveSignatureAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(orgSlug, "me/signature", data, NO_ACCESS);
  if (!opened.ok) {
    return opened.state;
  }
  const image = formText(data, "image");
  const problem = signatureProblem(image);
  if (problem) {
    return refused(problem);
  }
  const changed = await outdated(opened.accessToken, data);
  if (changed) {
    return refused(changed);
  }
  const outcome = await saveMySignature(opened.accessToken, image);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "signature"));
  }
  revalidatePath(`/${orgSlug}`, "layout");
  return { message: "Signature saved.", status: "done" };
}

/** Delete the saved signature. Forms that were signed with it keep it. */
export async function deleteSignatureAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(orgSlug, "me/signature", data, NO_ACCESS);
  if (!opened.ok) {
    return opened.state;
  }
  if (data.get("sure") !== "on") {
    return refused("Tick the box first. Nothing has changed.");
  }
  const changed = await outdated(opened.accessToken, data);
  if (changed) {
    return refused(changed);
  }
  const outcome = await deleteMySignature(opened.accessToken);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "signature"));
  }
  revalidatePath(`/${orgSlug}`, "layout");
  return { message: "Saved signature deleted.", status: "done" };
}
