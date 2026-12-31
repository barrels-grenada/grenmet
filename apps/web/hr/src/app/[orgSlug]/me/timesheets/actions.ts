"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { deleteDraft } from "@/lib/hr-timesheet-write";
import { isUuid } from "@/lib/leave-request-state";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";

/** Delete one of the person's own drafts. The API keeps every time sheet that was sent. */
export async function deleteDraftAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(
    orgSlug,
    "me/timesheets",
    data,
    "You cannot change time sheets in this organisation."
  );
  if (!opened.ok) {
    return opened.state;
  }
  const id = formText(data, "timesheet_id");
  if (!isUuid(id)) {
    return refused("Choose a draft from the list.");
  }
  const outcome = await deleteDraft(opened.accessToken, id);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "draft"));
  }
  revalidatePath(`/${opened.organisation.slug}/me/timesheets`);
  // The draft is gone after this, so the confirmation rides on the address.
  redirect(`/${opened.organisation.slug}/me/timesheets?done=deleted` as Route);
}
