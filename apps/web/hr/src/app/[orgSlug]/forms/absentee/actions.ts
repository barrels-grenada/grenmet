"use server";

import { absenceReasonSchema } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import type { AbsenteeReportState } from "@/lib/absentee-report-state";
import {
  ABSENTEE_NOTES_MAX_LENGTH,
  CONTACT_METHOD_MAX_LENGTH,
  checkAbsenteeFields,
  SHIFT_CODE_MAX_LENGTH,
} from "@/lib/absentee-report-state";
import { submitAbsenteeReport } from "@/lib/hr-absentee-report";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { isUuid } from "@/lib/leave-request-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requestId, sentFields } from "@/lib/sent-fields";
import { requireSession } from "@/lib/session";

const NO_ACCESS = "You cannot file an absentee report in this organisation.";
const TRY_AGAIN = "We could not send your absentee report just now. Try again.";
const KEPT = [
  "contact_attempted",
  "contact_method",
  "end_time",
  "expected_shift_code",
  "notes",
  "reason",
  "report_date",
  "start_time",
  "request_id",
] as const;

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * File an absentee report for the signed-in person. The organisation comes from
 * the slug and is checked against the person's own list; the person is the
 * session user and the department comes from their own employment read again
 * here, never from the form. The signing consent sends the saved signature
 * version the page showed. The API decides every rule beyond these shapes.
 */
export async function fileAbsenteeReportAction(
  orgSlug: string,
  _previous: AbsenteeReportState,
  data: FormData
): Promise<AbsenteeReportState> {
  const state = await fileReport(orgSlug, data);
  return state.status === "error"
    ? { ...state, sent: sentFields(data, KEPT) }
    : state;
}

async function fileReport(
  orgSlug: string,
  data: FormData
): Promise<AbsenteeReportState> {
  const session = await requireSession(`/${orgSlug}/forms/absentee`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }

  const reason = absenceReasonSchema.safeParse(text(data, "reason"));
  if (!reason.success) {
    return { status: "error", message: "Choose a reason." };
  }
  const reportDate = text(data, "report_date");
  const startTime = text(data, "start_time");
  const endTime = text(data, "end_time");
  const fieldProblem = checkAbsenteeFields({ endTime, reportDate, startTime });
  if (fieldProblem) {
    return { status: "error", message: fieldProblem };
  }
  const notes = text(data, "notes");
  const expectedShiftCode = text(data, "expected_shift_code");
  const contactMethod = text(data, "contact_method");
  if (
    notes.length > ABSENTEE_NOTES_MAX_LENGTH ||
    expectedShiftCode.length > SHIFT_CODE_MAX_LENGTH ||
    contactMethod.length > CONTACT_METHOD_MAX_LENGTH
  ) {
    return { status: "error", message: "One of the answers is too long." };
  }

  const signatureVersion = text(data, "signature_version");
  if (!signatureVersion) {
    return {
      status: "error",
      message: "Save your signature before you send an absentee report.",
    };
  }
  if (!isUuid(signatureVersion) || data.get("sign_consent") !== "on") {
    return {
      status: "error",
      message: "Tick the box to sign this report with your saved signature.",
    };
  }

  const employment = await loadMyEmployment(
    session.accessToken,
    access.organisation.id
  );
  if (!employment.ok) {
    if (employment.reason === "unavailable") {
      return { status: "error", message: TRY_AGAIN };
    }
    if (employment.reason === "not-employed") {
      return {
        status: "error",
        message: "You have no current employment record in this organisation.",
      };
    }
    return { status: "error", message: NO_ACCESS };
  }
  const departmentId = employment.employment.department_id;
  if (!departmentId) {
    return {
      status: "error",
      message:
        "Your employment record has no department yet. Ask HR to add one.",
    };
  }

  const outcome = await submitAbsenteeReport(session.accessToken, {
    contactAttempted: data.get("contact_attempted") === "on",
    contactMethod,
    departmentId,
    endTime,
    expectedShiftCode,
    notes,
    reason: reason.data,
    reportDate,
    requestId: requestId(data),
    signatureVersion,
    startTime,
    userId: session.userId,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/forms/absentee`);
    return {
      status: "done",
      message: "Your absentee report was sent and is waiting for approval.",
    };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "invalid") {
    return { status: "error", message: "Check the date, times and reason." };
  }
  return { status: "error", message: NO_ANSWER };
}
