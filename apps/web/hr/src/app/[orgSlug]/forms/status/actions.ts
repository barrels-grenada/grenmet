"use server";

import type { PersonnelStatus } from "@barrelsgd/api-client";
import { personnelStatusSchema } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import type { DailyStatusState, StatusShift } from "@/lib/daily-status-state";
import {
  checkDailyStatusAnswers,
  checkStatusPick,
  isStatusShift,
  STATUS_REMARKS_MAX_LENGTH,
  STATUS_TEXT_MAX_LENGTH,
} from "@/lib/daily-status-state";
import { loadStatusStaffing, submitDailyStatus } from "@/lib/hr-daily-status";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { isUuid } from "@/lib/leave-request-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requestId, sentFields } from "@/lib/sent-fields";
import { requireSession } from "@/lib/session";

const NO_ACCESS = "You cannot file a daily status report in this organisation.";
const TRY_AGAIN =
  "We could not send your daily status report just now. Try again.";
const KEPT = [
  "affected_operations",
  "affected_operations_explanation",
  "all_equipment_operational",
  "all_personnel_reported_on_time",
  "equipment_issue_reason",
  "equipment_remedy_action",
  "general_remarks",
  "incident_explanation",
  "incident_reports_submitted",
  "personnel_explanation",
  "request_id",
] as const;
/** One field for each person on the shift, named with their id. */
const PERSON_FIELD = "status_";

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({
  ok: false,
  message,
});

function readAnswers(data: FormData) {
  return {
    affectedOperations: text(data, "affected_operations"),
    affectedOperationsExplanation: text(
      data,
      "affected_operations_explanation"
    ),
    allEquipmentOperational: text(data, "all_equipment_operational"),
    allPersonnelReportedOnTime: text(data, "all_personnel_reported_on_time"),
    equipmentIssueReason: text(data, "equipment_issue_reason"),
    equipmentRemedyAction: text(data, "equipment_remedy_action"),
    incidentExplanation: text(data, "incident_explanation"),
    incidentReportsSubmitted: text(data, "incident_reports_submitted"),
    personnelExplanation: text(data, "personnel_explanation"),
  };
}

/** The shape checks that need no read: day, shift, answers, lengths, signing. */
function checkForm(data: FormData): Checked<{
  answers: ReturnType<typeof readAnswers>;
  generalRemarks: string;
  reportDate: string;
  shiftCode: StatusShift;
  signatureVersion: string;
}> {
  const reportDate = text(data, "report_date");
  const shiftCode = text(data, "shift_code");
  const pickProblem = checkStatusPick(reportDate, shiftCode);
  if (pickProblem || !isStatusShift(shiftCode)) {
    return fail(pickProblem ?? "Choose the shift: M, E or N.");
  }
  const answers = readAnswers(data);
  const answerProblem = checkDailyStatusAnswers(answers);
  if (answerProblem) {
    return fail(answerProblem);
  }
  const generalRemarks = text(data, "general_remarks");
  if (
    generalRemarks.length > STATUS_REMARKS_MAX_LENGTH ||
    Object.values(answers).some(
      (value) => value.length > STATUS_TEXT_MAX_LENGTH
    )
  ) {
    return fail("One of the answers is too long.");
  }
  const signatureVersion = text(data, "signature_version");
  if (!signatureVersion) {
    return fail("Save your signature before you send a daily status report.");
  }
  if (!isUuid(signatureVersion) || data.get("sign_consent") !== "on") {
    return fail("Tick the box to sign this report with your saved signature.");
  }
  return {
    ok: true,
    value: { answers, generalRemarks, reportDate, shiftCode, signatureVersion },
  };
}

/** The person's own department, read again here, never taken from the form. */
async function ownDepartment(
  accessToken: string,
  organisationId: string
): Promise<Checked<string>> {
  const employment = await loadMyEmployment(accessToken, organisationId);
  if (!employment.ok) {
    if (employment.reason === "unavailable") {
      return fail(TRY_AGAIN);
    }
    if (employment.reason === "not-employed") {
      return fail(
        "You have no current employment record in this organisation."
      );
    }
    return fail(NO_ACCESS);
  }
  const departmentId = employment.employment.department_id;
  return departmentId
    ? { ok: true, value: departmentId }
    : fail("Your employment record has no department yet. Ask HR to add one.");
}

/** Statuses for exactly the people the roster returned; anyone else is ignored. */
function pickEntries(
  data: FormData,
  people: { user_id: string }[]
): Checked<{ personnelStatus: PersonnelStatus; userId: string }[]> {
  const entries: { personnelStatus: PersonnelStatus; userId: string }[] = [];
  for (const person of people) {
    const picked = personnelStatusSchema.safeParse(
      text(data, `status_${person.user_id}`) || "UNCONFIRMED"
    );
    if (!picked.success) {
      return fail("Choose a status for each person.");
    }
    entries.push({ userId: person.user_id, personnelStatus: picked.data });
  }
  return { ok: true, value: entries };
}

/**
 * File the daily status report. The organisation comes from the slug and is
 * checked against the person's own list; the department comes from their own
 * employment read again here. The people listed are the ones the roster read
 * returns for that department, day and shift: a status for anyone else in the
 * form is ignored. The API decides who may report and that every person is
 * confirmed.
 */
export async function fileDailyStatusAction(
  orgSlug: string,
  _previous: DailyStatusState,
  data: FormData
): Promise<DailyStatusState> {
  const state = await fileReport(orgSlug, data);
  const people = [...data.keys()].filter((key) => key.startsWith(PERSON_FIELD));
  return state.status === "error"
    ? { ...state, sent: sentFields(data, [...KEPT, ...people]) }
    : state;
}

async function fileReport(
  orgSlug: string,
  data: FormData
): Promise<DailyStatusState> {
  const session = await requireSession(`/${orgSlug}/forms/status`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const form = checkForm(data);
  if (!form.ok) {
    return { status: "error", message: form.message };
  }
  const { answers, generalRemarks, reportDate, shiftCode, signatureVersion } =
    form.value;
  const department = await ownDepartment(
    session.accessToken,
    access.organisation.id
  );
  if (!department.ok) {
    return { status: "error", message: department.message };
  }
  const departmentId = department.value;
  const roster = await loadStatusStaffing(
    session.accessToken,
    departmentId,
    reportDate,
    shiftCode
  );
  if (!roster.ok) {
    return {
      status: "error",
      message: roster.reason === "refused" ? roster.message : TRY_AGAIN,
    };
  }
  const entries = pickEntries(data, roster.staffing.entries);
  if (!entries.ok) {
    return { status: "error", message: entries.message };
  }

  const outcome = await submitDailyStatus(session.accessToken, {
    affectedOperations: answers.affectedOperations === "Yes",
    affectedOperationsExplanation: answers.affectedOperationsExplanation,
    allEquipmentOperational: answers.allEquipmentOperational === "Yes",
    allPersonnelReportedOnTime: answers.allPersonnelReportedOnTime === "Yes",
    departmentId,
    entries: entries.value,
    equipmentIssueReason: answers.equipmentIssueReason,
    equipmentRemedyAction: answers.equipmentRemedyAction,
    generalRemarks,
    incidentExplanation: answers.incidentExplanation,
    incidentReportsSubmitted: answers.incidentReportsSubmitted === "Yes",
    personnelExplanation: answers.personnelExplanation,
    reportDate,
    shiftCode,
    requestId: requestId(data),
    signatureVersion,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/forms/status`);
    return {
      status: "done",
      message: "Your daily status report was sent and is waiting for approval.",
    };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "invalid") {
    return { status: "error", message: "Check the answers and statuses." };
  }
  return { status: "error", message: NO_ANSWER };
}
