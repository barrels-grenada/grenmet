"use server";

import { revalidatePath } from "next/cache";
import { deleteMySignature, saveMySignature } from "@/lib/hr-my-signature";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";
import { signatureProblem } from "@/lib/signature-image";

const NO_ACCESS = "You cannot save a signature in this organisation.";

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
  const outcome = await deleteMySignature(opened.accessToken);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "signature"));
  }
  revalidatePath(`/${orgSlug}`, "layout");
  return { message: "Saved signature deleted.", status: "done" };
}
