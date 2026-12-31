"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { confirmMyDeduction } from "@/lib/hr-my-deductions";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import type { SetupFormState } from "@/lib/setup-form-state";

/** Confirm one of the person's own deductions. The API takes nobody else's. */
export async function confirmDeductionAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(
    formText(data, "org_slug"),
    "me/deductions",
    data,
    "You cannot confirm deductions in this organisation."
  );
  if (!opened.ok) {
    return opened.state;
  }
  const deductionId = formText(data, "deduction_id");
  if (!isUuid(deductionId)) {
    return refused("This deduction is not in your list any more.");
  }
  const outcome = await confirmMyDeduction(opened.accessToken, deductionId);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "confirmation"));
  }
  const path = `/${opened.organisation.slug}/me/deductions`;
  revalidatePath(path);
  return redirect(`${path}?done=confirmed` as Route);
}
