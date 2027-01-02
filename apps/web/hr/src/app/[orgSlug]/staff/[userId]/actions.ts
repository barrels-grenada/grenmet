"use server";

import {
  employmentStatusSchema,
  employmentUpdateSchema,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import {
  changeEmploymentStatus,
  correctEmployment,
  moveStaff,
  readPosition,
} from "@/lib/hr-staff-edit";
import { formatRecordDate } from "@/lib/my-record-format";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { todayInGrenada } from "@/lib/roster-format";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change staff records in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const STEP_UP_MESSAGE =
  "Confirm your sign-in with two-step verification, then try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The slug is re-checked against the person's own organisations and the
 * record is read again from that organisation, so a foreign or unknown id is
 * refused here before anything is written. Both come as fields, not bound to the
 * action, so that the forms also work with scripts off.
 */
async function findRecord(data: FormData) {
  const orgSlug = text(data, "org_slug");
  const userId = text(data, "user_id");
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/staff/${userId}`,
    data
  );
  if (refusal) {
    return { ok: false as const, state: error(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { ok: false as const, state: error(NO_ACCESS) };
  }
  const load = await loadStaffRecord(
    session.accessToken,
    access.organisation.id,
    userId
  );
  if (!load.ok) {
    return {
      ok: false as const,
      state: error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS),
    };
  }
  return {
    ok: true as const,
    accessToken: session.accessToken,
    organisationId: access.organisation.id,
    orgSlug: access.organisation.slug,
    record: load.record,
  };
}

/** Change a person's employment status (its own key, `hr.employment.end`, checked by the API). */
export async function changeStatusAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const found = await findRecord(data);
  if (!found.ok) {
    return found.state;
  }
  const status = employmentStatusSchema.safeParse(text(data, "status"));
  if (!status.success) {
    return error("Choose a status from the list.");
  }
  if (status.data === found.record.employment_status) {
    return error("The person already has this status.");
  }
  const outcome = await changeEmploymentStatus(
    found.accessToken,
    found.record.user_id,
    status.data
  );
  if (outcome.ok) {
    revalidatePath(`/${found.orgSlug}/staff`, "layout");
    return { status: "done", message: outcome.value.message };
  }
  if (outcome.reason === "step-up") {
    return error(STEP_UP_MESSAGE);
  }
  return error(writeFailureMessage(outcome, "status"));
}

/** Move a person to another department or grade (the grade chosen decides the department). */
export async function moveStaffAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const found = await findRecord(data);
  if (!found.ok) {
    return found.state;
  }
  const gradeId = text(data, "grade");
  if (!gradeId) {
    return error("Choose a department and grade.");
  }
  const grades = await loadOrganisationGrades(
    found.accessToken,
    found.organisationId
  );
  if (!grades.ok) {
    return error(grades.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const grade = grades.grades.find(
    (item) => item.id === gradeId && item.is_active
  );
  if (!grade) {
    return error("Choose a department and grade.");
  }
  if (grade.id === found.record.grade_id) {
    return error("The person already has this department and grade.");
  }
  const outcome = await moveStaff(
    found.accessToken,
    found.organisationId,
    found.record,
    { departmentId: grade.department_id, gradeId: grade.id }
  );
  if (outcome.ok) {
    revalidatePath(`/${found.orgSlug}/staff`, "layout");
    return { status: "done", message: outcome.value.message };
  }
  if (outcome.reason === "step-up") {
    return error(STEP_UP_MESSAGE);
  }
  return error(writeFailureMessage(outcome, "department and grade"));
}

/** What to confirm before the last day `saved` becomes `day` (null clears it). */
function dayQuestion(
  day: string | null,
  saved: string | null | undefined,
  active: boolean
) {
  const today = todayInGrenada();
  if (active && saved && saved < today && !(day && day < today))
    return "Confirm that the roles of this employment work again at once.";
  if (!day || (day > today && day <= yearAfter(today))) return;
  if (day > today) return "Confirm a last day more than a year ahead.";
  return day === today
    ? "Confirm that the roles of this employment end at midnight tonight."
    : "Confirm that the roles of this employment end at once.";
}

function yearAfter(day: string) {
  return `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`;
}

function dayProblem(
  day: string,
  start: string | null | undefined
): string | undefined {
  if (!(day && employmentUpdateSchema.safeParse({ end_date: day }).success))
    return "Enter a complete last day of employment.";
  if (start && day < start)
    return `The last day cannot be before the start date (${formatRecordDate(start)}).`;
  return undefined;
}

type Found = Extract<Awaited<ReturnType<typeof findRecord>>, { ok: true }>;

/** The new position, or why it is refused. */
async function positionChange(found: Found, data: FormData) {
  const { record, organisationId, accessToken } = found;
  if (record.grade_id || record.grade_label)
    return "Position comes from the grade. Change the grade instead.";
  const current = await readPosition(
    accessToken,
    organisationId,
    record.user_id
  );
  if (current === undefined)
    return "We could not check this position. Check your permission and try again.";
  if (data.get("previous") !== current)
    return `Someone else changed the position. It is now ${current || "not set"}.`;
  const position = text(data, "position");
  if (!position || position.length > 150)
    return "Enter a position of up to 150 characters.";
  return { position };
}

/** The new last day (null clears it), or why it is refused. */
function dayChange({ record }: Found, data: FormData) {
  if (data.get("previous") !== (record.end_date ?? "")) {
    return `Someone else changed the last day. It is now ${record.end_date ? formatRecordDate(record.end_date) : "not set"}.`;
  }
  const day = data.get("clear") === "yes" ? null : text(data, "day");
  const problem = day === null ? undefined : dayProblem(day, record.start_date);
  if (problem) return problem;
  const question = dayQuestion(
    day,
    record.end_date,
    record.employment_status === "ACTIVE"
  );
  if (question && data.get("confirm") !== "yes") return question;
  return { end_date: day };
}

export async function correctEmploymentAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState & { typed?: string }> {
  const found = await findRecord(data);
  const typed = String(
    data.get(data.has("position") ? "position" : "day") ?? ""
  );
  if (!found.ok) return { ...found.state, typed };
  const refuse = (message: string) => ({ ...error(message), typed });
  const change = data.has("position")
    ? await positionChange(found, data)
    : dayChange(found, data);
  if (typeof change === "string") {
    revalidatePath(`/${found.orgSlug}/staff`, "layout");
    return refuse(change);
  }
  const outcome = await correctEmployment(
    found.accessToken,
    found.record.user_id,
    change
  );
  if (outcome.ok) {
    revalidatePath(`/${found.orgSlug}/staff`, "layout");
    return { status: "done", message: outcome.value.message };
  }
  if (outcome.reason === "step-up") return refuse(STEP_UP_MESSAGE);
  if (outcome.reason === "refused") {
    if (outcome.message.includes("organisation-wide roles"))
      return refuse(
        "This person holds organisation-wide roles. Ask an HR administrator for the whole organisation to change the last day."
      );
    if (
      outcome.message.includes("Supervisors can update") ||
      outcome.message.includes("Insufficient permission")
    )
      return refuse("You do not have permission to make this change.");
  }
  return refuse(writeFailureMessage(outcome, "employment"));
}
