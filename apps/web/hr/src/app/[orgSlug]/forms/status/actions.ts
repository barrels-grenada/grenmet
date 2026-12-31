"use server";

import type {
  StatusReportCreate,
  StatusReportEntryInput,
} from "@barrelsgd/api-client";
import { personnelStatusSchema } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isClockTime } from "@/lib/absentee-report-state";
import type { StatusPerson } from "@/lib/daily-status-state";
import {
  checkDailyStatusAnswers,
  checkStatusPick,
  currentShift,
  NOT_ON_SHIFT,
  STATUS_NOTES_MAX_LENGTH,
  STATUS_REMARKS_MAX_LENGTH,
  STATUS_TEXT_MAX_LENGTH,
  statusPeople,
} from "@/lib/daily-status-state";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import {
  formToChange,
  ownDepartment,
  readSigning,
  saveForm,
} from "@/lib/form-save";
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import { loadStatusReport, statusWrites } from "@/lib/hr-filed-forms";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";

const WORDS = FILED_KINDS.status;
const NO_ACCESS = "You cannot file a daily status report in this organisation.";

function readAnswers(data: FormData) {
  return {
    affectedOperations: formText(data, "affected_operations"),
    affectedOperationsExplanation: formText(
      data,
      "affected_operations_explanation"
    ),
    allEquipmentOperational: formText(data, "all_equipment_operational"),
    allPersonnelReportedOnTime: formText(
      data,
      "all_personnel_reported_on_time"
    ),
    equipmentIssueReason: formText(data, "equipment_issue_reason"),
    equipmentRemedyAction: formText(data, "equipment_remedy_action"),
    incidentExplanation: formText(data, "incident_explanation"),
    incidentReportsSubmitted: formText(data, "incident_reports_submitted"),
    personnelExplanation: formText(data, "personnel_explanation"),
  };
}

/** Yes, no, or not answered yet, which only a draft may be. */
function yesNo(answer: string): boolean | null {
  return answer === "Yes" || answer === "No" ? answer === "Yes" : null;
}

type Report = Omit<StatusReportCreate, "department_id" | "entries">;

/** The report without its people. A draft may leave questions open. */
function readReport(data: FormData, sending: boolean): Report | string {
  const reportDate = formText(data, "report_date");
  const shift = formText(data, "shift_code");
  const answers = readAnswers(data);
  const problem =
    checkStatusPick(reportDate, shift) ??
    (sending ? checkDailyStatusAnswers(answers) : null);
  if (problem) {
    return problem;
  }
  const remarks = formText(data, "general_remarks");
  const absences = formText(data, "personnel_summary");
  if (
    remarks.length > STATUS_REMARKS_MAX_LENGTH ||
    [absences, ...Object.values(answers)].some(
      (value) => value.length > STATUS_TEXT_MAX_LENGTH
    )
  ) {
    return "One of the answers is too long.";
  }
  const onTime = yesNo(answers.allPersonnelReportedOnTime);
  const affected = yesNo(answers.affectedOperations);
  const equipment = yesNo(answers.allEquipmentOperational);
  const incidents = yesNo(answers.incidentReportsSubmitted);
  // An explanation is left out only when the answer says that there is none to give.
  return {
    affected_operations: affected,
    affected_operations_explanation:
      affected === false ? null : answers.affectedOperationsExplanation || null,
    all_equipment_operational: equipment,
    all_personnel_reported_on_time: onTime,
    equipment_issue_reason: equipment
      ? null
      : answers.equipmentIssueReason || null,
    equipment_remedy_action: equipment
      ? null
      : answers.equipmentRemedyAction || null,
    general_remarks: remarks || null,
    incident_explanation: incidents
      ? null
      : answers.incidentExplanation || null,
    incident_reports_submitted: incidents,
    personnel_explanation: onTime ? null : answers.personnelExplanation || null,
    personnel_summary: absences || null,
    report_date: reportDate,
    shift_code: shift,
  };
}

/** What is said about exactly the people the report lists; anyone else is ignored. */
function readPeople(
  data: FormData,
  people: readonly StatusPerson[]
): StatusReportEntryInput[] | string {
  const entries: StatusReportEntryInput[] = [];
  for (const { name, offRoster, userId } of people) {
    const picked = formText(data, `status_${userId}`);
    if (offRoster && picked === NOT_ON_SHIFT) {
      continue;
    }
    const status = personnelStatusSchema.safeParse(picked || "UNCONFIRMED");
    const arrival = formText(data, `arrival_${userId}`);
    const departure = formText(data, `departure_${userId}`);
    const notes = formText(data, `notes_${userId}`);
    if (!status.success) {
      return `Choose a status for ${name}.`;
    }
    if ([arrival, departure].some((time) => time && !isClockTime(time))) {
      return `Enter the times of ${name} as hours and minutes, for example 08:30.`;
    }
    if (notes.length > STATUS_NOTES_MAX_LENGTH) {
      return `The note about ${name} is too long.`;
    }
    entries.push({
      arrival_time: arrival || null,
      departure_time: departure || null,
      notes: notes || null,
      personnel_status: status.data,
      user_id: userId,
    });
  }
  return entries;
}

/** The saved report with its people, flat, as `formToChange` checks it. */
async function findReport(accessToken: string, id: string) {
  const load = await loadStatusReport(accessToken, id);
  return load.ok
    ? {
        ok: true as const,
        value: { ...load.value.report, entries: load.value.entries },
      }
    : load;
}

/**
 * Save a daily status report as a draft, or sign and send it; `intent` is the button. The
 * department comes from the person's own employment, and the people are the ones the
 * roster of that day and shift lists, or the saved report already named, all read here.
 * The API decides who may report and that everybody is confirmed.
 */
export async function saveStatusAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openAction(
    formText(data, "org_slug"),
    "forms/status",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation, userId } = opened;
  const sending = data.get("intent") !== "draft";
  const report = readReport(data, sending);
  if (typeof report === "string") {
    return refused(report);
  }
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
    find: (id) => findReport(accessToken, id),
    author: (saved) => saved.submitted_by_user_id,
    userId,
    words: WORDS,
  });
  if (!existing.ok) {
    return refused(existing.message);
  }
  const saved = existing.value;
  const roster = await loadStatusStaffing(
    accessToken,
    department.value,
    report.report_date,
    report.shift_code
  );
  if (!roster.ok) {
    return refused(
      roster.reason === "refused"
        ? roster.message
        : "We could not save your daily status report just now. Try again."
    );
  }
  const sameShift =
    saved?.report_date === report.report_date &&
    currentShift(saved.shift_code) === report.shift_code;
  const entries = readPeople(
    data,
    statusPeople(roster.staffing.entries, sameShift ? saved.entries : [])
  );
  if (typeof entries === "string") {
    return refused(entries);
  }
  const failure = await saveForm({
    body: {
      ...report,
      department_id: department.value,
      entries,
      // Not asked here, so they go back as they were, unless they are about another shift.
      ...(sameShift && {
        communications_status: saved.communications_status,
        equipment_summary: saved.equipment_summary,
        navaids_status: saved.navaids_status,
        runway_status: saved.runway_status,
        shift_period: saved.shift_period,
        weather_summary: saved.weather_summary,
      }),
    },
    exists: saved !== null,
    signed: signing?.value ?? null,
    words: WORDS,
    writes: statusWrites(accessToken, saved?.id ?? ""),
  });
  const path = `/${organisation.slug}/forms/status`;
  // Also after a refusal: the change may be saved although it was not sent.
  revalidatePath(path, "layout");
  return failure
    ? refused(failure)
    : redirect(`${path}?done=${sending ? "sent" : "draft"}` as Route);
}
