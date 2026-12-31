"use server";

import type { ShiftSwapRequestCreate } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import {
  formToChange,
  ownDepartment,
  readSigning,
  saveForm,
} from "@/lib/form-save";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { exchangeWrites, findExchange } from "@/lib/hr-filed-forms";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import type { SetupFormState } from "@/lib/setup-form-state";
import {
  checkShiftExchangeFields,
  SHIFT_CODE_MAX_LENGTH,
  SHIFT_EXCHANGE_REASON_MAX_LENGTH,
} from "@/lib/shift-exchange-state";

const WORDS = FILED_KINDS["shift-exchange"];
const NO_ACCESS = "You cannot file a shift exchange in this organisation.";

type Fields = Omit<ShiftSwapRequestCreate, "department_id">;

function readFields(data: FormData, userId: string): Fields | string {
  const colleague = formText(data, "counterpart_user_id");
  if (!isUuid(colleague)) {
    return "Choose the colleague to swap with.";
  }
  if (colleague === userId) {
    return "Choose a colleague, not yourself.";
  }
  const sourceDate = formText(data, "source_date");
  const targetDate = formText(data, "target_date");
  const problem = checkShiftExchangeFields({ sourceDate, targetDate });
  if (problem) {
    return problem;
  }
  const sourceShift = formText(data, "source_shift_code");
  const targetShift = formText(data, "target_shift_code");
  if (!(sourceShift && targetShift)) {
    return "Enter both shift codes.";
  }
  const reason = formText(data, "reason");
  if (
    sourceShift.length > SHIFT_CODE_MAX_LENGTH ||
    targetShift.length > SHIFT_CODE_MAX_LENGTH ||
    reason.length > SHIFT_EXCHANGE_REASON_MAX_LENGTH
  ) {
    return "One of the answers is too long.";
  }
  return {
    counterpart_user_id: colleague,
    reason: reason || null,
    source_date: sourceDate,
    source_shift_code: sourceShift,
    swap_type: "TEMPORARY",
    target_date: targetDate,
    target_shift_code: targetShift,
  };
}

/** Why the colleague cannot be chosen, or null when they work in the department. */
async function colleagueProblem(
  accessToken: string,
  departmentId: string,
  userId: string,
  colleague: string
): Promise<string | null> {
  const load = await loadCoApproverChoices(accessToken, departmentId, userId);
  if (!load.ok) {
    return load.reason === "unavailable"
      ? "We could not save your shift exchange just now. Try again."
      : NO_ACCESS;
  }
  return load.choices.some((choice) => choice.userId === colleague)
    ? null
    : "Choose a colleague from your own department.";
}

/**
 * Save a shift exchange of the signed-in person as a draft, or sign and send it; `intent`
 * is the button. The department comes from their own employment and the colleague must be
 * on that department's own list, both read here, never taken on trust from the form. The
 * API checks the duties, and asks the colleague first.
 */
export async function saveExchangeAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(
    formText(data, "org_slug"),
    "forms/shift-exchange",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation, userId } = opened;
  const fields = readFields(data, userId);
  if (typeof fields === "string") {
    return refused(fields);
  }
  const sending = data.get("intent") !== "draft";
  const signing = sending ? readSigning(data, userId, WORDS) : null;
  if (signing && !signing.ok) {
    return refused(signing.message);
  }
  const department = await ownDepartment(accessToken, organisation.id, WORDS);
  if (!department.ok) {
    return refused(department.message);
  }
  const problem = await colleagueProblem(
    accessToken,
    department.value,
    userId,
    fields.counterpart_user_id
  );
  if (problem) {
    return refused(problem);
  }
  const existing = await formToChange({
    data,
    departmentId: department.value,
    find: (id) => findExchange(accessToken, organisation.id, id),
    author: (exchange) => exchange.requesting_user_id,
    userId,
    words: WORDS,
  });
  if (!existing.ok) {
    return refused(existing.message);
  }
  const failure = await saveForm({
    body: { ...fields, department_id: department.value },
    exists: existing.value !== null,
    signed: signing?.value ?? null,
    words: WORDS,
    writes: exchangeWrites(accessToken, existing.value?.id ?? ""),
  });
  const path = `/${organisation.slug}/forms/shift-exchange`;
  // Also after a refusal: the change may be saved although it was not sent.
  revalidatePath(path, "layout");
  return failure
    ? refused(failure)
    : redirect(`${path}?done=${sending ? "sent" : "draft"}` as Route);
}
