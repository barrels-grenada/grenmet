"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { DraftKind } from "@/lib/filed-form-shared";
import { DRAFT_KINDS } from "@/lib/filed-form-shared";
import { deleteDraft } from "@/lib/hr-filed-forms";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import type { SetupFormState } from "@/lib/setup-form-state";

const PLACE: Record<DraftKind, string> = {
  absentee: "forms/absentee",
  leave: "me/leave",
  "shift-exchange": "forms/shift-exchange",
  status: "forms/status",
};

/**
 * Deletes one own form that was never sent, then goes back to the list. The API
 * refuses a form of somebody else, and one that was ever sent.
 */
export async function deleteDraftAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const kind = DRAFT_KINDS.find((item) => item === data.get("kind"));
  const place = kind ? PLACE[kind] : "forms";
  const opened = await openAction(
    formText(data, "org_slug"),
    place,
    data,
    "You cannot delete a form in this organisation."
  );
  if (!opened.ok) {
    return opened.state;
  }
  const id = formText(data, "form_id");
  if (!(kind && isUuid(id))) {
    return refused("Open the draft again from the list.");
  }
  if (data.get("sure") !== "on") {
    return refused("Tick the box first. Nothing is deleted.");
  }
  const outcome = await deleteDraft(opened.accessToken, kind, id);
  const path = `/${opened.organisation.slug}/${place}`;
  revalidatePath(path, "layout");
  if (!outcome.ok) {
    return refused(
      outcome.reason === "unavailable"
        ? "We could not tell whether the draft was deleted. Look at the list."
        : writeFailureMessage(outcome, "draft")
    );
  }
  return redirect(`${path}?done=deleted` as Route);
}
