"use server";

import type { LeaveRequestPublic } from "@barrelsgd/api-client";
import { leaveTypeSchema } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { LeaveRequestOutcome } from "@/lib/hr-leave-request";
import {
  resubmitLeaveRequest,
  submitLeaveRequest,
} from "@/lib/hr-leave-request";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyLeaveRequests } from "@/lib/hr-my-leave";
import type { LeaveRequestState } from "@/lib/leave-request-state";
import {
  canChangeLeave,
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

const CHANGED =
  "This request was changed or sent since this page was opened. Open My leave to see it.";

/**
 * The person's own request that the form changes, read again now: null for a new one,
 * or a message. `shown_at` is the last change the page showed, so an old tab does not
 * write over a newer one.
 */
async function requestToChange(
  accessToken: string,
  organisationId: string,
  data: FormData
): Promise<LeaveRequestPublic | null | string> {
  const id = text(data, "request_id");
  if (!id) {
    return null;
  }
  const load = await loadMyLeaveRequests(accessToken, organisationId);
  if (!load.ok) {
    return load.reason === "unavailable" ? TRY_AGAIN : NO_ACCESS;
  }
  const request = load.list.data.find((item) => item.id === id);
  return request &&
    canChangeLeave(request) &&
    request.updated_at === text(data, "shown_at")
    ? request
    : CHANGED;
}

const NO_EMPLOYMENT = {
  "not-employed": "You have no current employment record in this organisation.",
  "not-granted": NO_ACCESS,
  unavailable: TRY_AGAIN,
};

function whyNotSent(outcome: Exclude<LeaveRequestOutcome, { ok: true }>) {
  switch (outcome.reason) {
    case "refused":
      return outcome.message;
    case "no-working-days":
      return "Those dates have no working days. Check the dates or enter the days.";
    case "invalid":
      return "Check the leave type and dates.";
    default:
      return TRY_AGAIN;
  }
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
 * Request leave from My leave, or change a returned or unsent request and send it. The organisation comes from the slug and is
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

  const existing = await requestToChange(
    session.accessToken,
    access.organisation.id,
    data
  );
  if (typeof existing === "string") {
    return { status: "error", message: existing };
  }

  const leaveType = leaveTypeSchema.safeParse(text(data, "leave_type"));
  if (
    !(
      leaveType.success &&
      (FORM_LEAVE_TYPES.includes(leaveType.data) ||
        leaveType.data === existing?.leave_type)
    )
  ) {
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
    return { status: "error", message: NO_EMPLOYMENT[employment.reason] };
  }
  const departmentId = employment.employment.department_id;
  if (!departmentId) {
    return {
      status: "error",
      message:
        "Your employment record has no department yet. Ask HR to add one.",
    };
  }

  const fields = {
    coApproverUserIds: coApprovers.userIds,
    daysRequested: days,
    departmentId,
    endDate,
    leaveType: leaveType.data,
    note,
    signatureVersion,
    startDate,
  };
  const outcome = existing
    ? await resubmitLeaveRequest(session.accessToken, existing, fields)
    : await submitLeaveRequest(session.accessToken, fields);
  if (existing) {
    // Also after a refusal: the change may be saved although it was not sent.
    revalidatePath(`/${orgSlug}/me/leave`, "layout");
  }
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/me/leave`);
    if (existing) {
      // Its page has nothing to show any more, so the list says it.
      redirect(`/${access.organisation.slug}/me/leave?sent=1` as Route);
    }
    return {
      status: "done",
      message: "Your leave request was sent and is waiting for approval.",
    };
  }
  return { status: "error", message: whyNotSent(outcome) };
}
