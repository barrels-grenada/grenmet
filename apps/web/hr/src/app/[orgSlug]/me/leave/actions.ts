"use server";

import { leaveTypeSchema } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { submitLeaveRequest } from "@/lib/hr-leave-request";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import type { LeaveRequestState } from "@/lib/leave-request-state";
import {
  checkLeaveDates,
  FORM_LEAVE_TYPES,
  isUuid,
  NOTE_MAX_LENGTH,
  parseCoApprovers,
  parseDaysRequested,
} from "@/lib/leave-request-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";

const NO_ACCESS = "You cannot request leave in this organisation.";
const TRY_AGAIN = "We could not send your leave request just now. Try again.";

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** Why the request is not signed yet, or null. */
function checkSignature(version: string, data: FormData): string | null {
  if (!version) {
    return "Save your signature before you send a leave request.";
  }
  if (!isUuid(version) || data.get("sign_consent") !== "on") {
    return "Tick the box to sign this request with your saved signature.";
  }
  return null;
}

/**
 * Request leave from My leave. The organisation comes from the slug and is
 * checked against the person's own list; the department comes from their own
 * employment read again here, never from the form. The person must tick the
 * signing consent, which sends the saved signature version the page showed; the
 * API refuses it if the signature changed since. Co-approvers are user IDs; the
 * API checks each is an active employee of the organisation. The API decides
 * every rule beyond these shapes.
 */
export async function requestLeaveAction(
  orgSlug: string,
  _previous: LeaveRequestState,
  data: FormData
): Promise<LeaveRequestState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/me/leave/new`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }

  const leaveType = leaveTypeSchema.safeParse(text(data, "leave_type"));
  if (!(leaveType.success && FORM_LEAVE_TYPES.includes(leaveType.data))) {
    return { status: "error", message: "Choose a leave type." };
  }
  const startDate = text(data, "start_date");
  const endDate = text(data, "end_date");
  const dateProblem = checkLeaveDates(startDate, endDate);
  if (dateProblem) {
    return { status: "error", message: dateProblem };
  }
  const days = parseDaysRequested(text(data, "days_requested"));
  if (days === "invalid") {
    return {
      status: "error",
      message: "Enter the days as a whole or half number, or leave it blank.",
    };
  }
  const note = text(data, "note");
  if (note.length > NOTE_MAX_LENGTH) {
    return {
      status: "error",
      message: `Keep the note under ${NOTE_MAX_LENGTH} characters.`,
    };
  }

  const signatureVersion = text(data, "signature_version");
  const signatureProblem = checkSignature(signatureVersion, data);
  if (signatureProblem) {
    return { status: "error", message: signatureProblem };
  }
  const coApprovers = parseCoApprovers(
    data
      .getAll("co_approver_user_ids")
      .filter((value): value is string => typeof value === "string"),
    session.userId
  );
  if (!coApprovers.ok) {
    return { status: "error", message: coApprovers.message };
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

  const outcome = await submitLeaveRequest(session.accessToken, {
    coApproverUserIds: coApprovers.userIds,
    daysRequested: days,
    departmentId,
    endDate,
    leaveType: leaveType.data,
    note,
    signatureVersion,
    startDate,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/me/leave`);
    return {
      status: "done",
      message: "Your leave request was sent and is waiting for approval.",
    };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "no-working-days") {
    return {
      status: "error",
      message:
        "Those dates have no working days. Check the dates or enter the days.",
    };
  }
  if (outcome.reason === "invalid") {
    return { status: "error", message: "Check the leave type and dates." };
  }
  return { status: "error", message: TRY_AGAIN };
}
