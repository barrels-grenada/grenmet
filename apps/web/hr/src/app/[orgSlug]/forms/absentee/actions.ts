"use server";

import type { AbsenteeReportCreate } from "@barrelsgd/api-client";
import { absenceReasonSchema } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  ABSENTEE_NOTES_MAX_LENGTH,
  CONTACT_METHOD_MAX_LENGTH,
  checkAbsenteeFields,
  SHIFT_CODE_MAX_LENGTH,
} from "@/lib/absentee-report-state";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import {
  formToChange,
  ownDepartment,
  readSigning,
  saveForm,
} from "@/lib/form-save";
import { absenceWrites, findAbsence } from "@/lib/hr-filed-forms";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import type { SetupFormState } from "@/lib/setup-form-state";

const WORDS = FILED_KINDS.absentee;
const NO_ACCESS = "You cannot file an absentee report in this organisation.";
type Fields = Omit<AbsenteeReportCreate, "department_id" | "user_id">;

function readFields(data: FormData): Fields | string {
  const reason = absenceReasonSchema.safeParse(formText(data, "reason"));
  if (!reason.success) {
    return "Choose a reason.";
  }
  const reportDate = formText(data, "report_date");
  const startTime = formText(data, "start_time");
  const endTime = formText(data, "end_time");
  const problem = checkAbsenteeFields({ endTime, reportDate, startTime });
  if (problem) {
    return problem;
  }
  const notes = formText(data, "notes");
  const shift = formText(data, "expected_shift_code");
  const method = formText(data, "contact_method");
  if (
    notes.length > ABSENTEE_NOTES_MAX_LENGTH ||
    shift.length > SHIFT_CODE_MAX_LENGTH ||
    method.length > CONTACT_METHOD_MAX_LENGTH
  ) {
    return "One of the answers is too long.";
  }
  const contacted = data.get("contact_attempted") === "on";
  return {
    absence_end_time: endTime || null,
    absence_start_time: startTime || null,
    contact_attempted: contacted,
    contact_method: contacted ? method || null : null,
    expected_shift_code: shift || null,
    notes: notes || null,
    reason: reason.data,
    report_date: reportDate,
  };
}

/**
 * Save an absentee report as a draft, or sign and send it; `intent` is the button. It is
 * about the signed-in person, or a colleague they choose: the API decides for whom they
 * may report. The department comes from their own employment, read here, never from the
 * form.
 */
export async function saveAbsenteeAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(
    formText(data, "org_slug"),
    "forms/absentee",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation, userId } = opened;
  const fields = readFields(data);
  if (typeof fields === "string") {
    return refused(fields);
  }
  const absent = formText(data, "user_id") || userId;
  if (!isUuid(absent)) {
    return refused("Choose who was absent.");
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
  const existing = await formToChange({
    data,
    departmentId: department.value,
    find: (id) => findAbsence(accessToken, organisation.id, id),
    author: (report) => report.submitted_by_user_id,
    userId,
    words: WORDS,
  });
  if (!existing.ok) {
    return refused(existing.message);
  }
  const report = existing.value;
  const asBefore =
    report?.user_id === absent && report.report_date === fields.report_date;
  // The shift of the old day or person, unless the page emptied the field for the new one.
  const oldShift =
    report !== null &&
    !asBefore &&
    formText(data, "shift_checked") !== "yes" &&
    fields.expected_shift_code === report.expected_shift_code;
  const failure = await saveForm({
    body: {
      ...fields,
      department_id: department.value,
      // Left blank, the API takes it from the published roster.
      expected_shift_code: oldShift ? null : fields.expected_shift_code,
      user_id: absent,
      // Not asked here, so it goes back as it was.
      ...(report?.user_id === absent && {
        replacement_arranged: report.replacement_arranged,
        replacement_user_id: report.replacement_user_id,
      }),
    },
    exists: report !== null,
    signed: signing?.value ?? null,
    words: WORDS,
    writes: absenceWrites(accessToken, report?.id ?? ""),
  });
  const path = `/${organisation.slug}/forms/absentee`;
  // Also after a refusal: the change may be saved although it was not sent.
  revalidatePath(path, "layout");
  return failure
    ? refused(failure)
    : redirect(`${path}?done=${sending ? "sent" : "draft"}` as Route);
}
