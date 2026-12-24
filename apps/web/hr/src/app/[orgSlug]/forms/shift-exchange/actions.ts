"use server";

import { revalidatePath } from "next/cache";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import type { ShiftExchangeFields } from "@/lib/hr-shift-exchange";
import { submitShiftExchange } from "@/lib/hr-shift-exchange";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { isUuid } from "@/lib/leave-request-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requestId, sentFields } from "@/lib/sent-fields";
import { requireSession } from "@/lib/session";
import type { ShiftExchangeState } from "@/lib/shift-exchange-state";
import {
  checkShiftExchangeFields,
  SHIFT_CODE_MAX_LENGTH,
  SHIFT_EXCHANGE_REASON_MAX_LENGTH,
} from "@/lib/shift-exchange-state";

const NO_ACCESS = "You cannot file a shift exchange in this organisation.";
const TRY_AGAIN = "We could not send your shift exchange just now. Try again.";
const KEPT = [
  "counterpart_user_id",
  "reason",
  "source_date",
  "source_shift_code",
  "target_date",
  "target_shift_code",
  "request_id",
] as const;

type ExchangeInput = Omit<
  ShiftExchangeFields,
  "departmentId" | "requestId" | "signatureVersion"
>;

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** The shape checks that need nothing from the API: the first problem wins. */
function readExchange(
  data: FormData,
  selfUserId: string
): { ok: true; input: ExchangeInput } | { ok: false; message: string } {
  const counterpartUserId = text(data, "counterpart_user_id");
  if (!isUuid(counterpartUserId)) {
    return { ok: false, message: "Choose the colleague to swap with." };
  }
  if (counterpartUserId === selfUserId) {
    return { ok: false, message: "Choose a colleague, not yourself." };
  }
  const input: ExchangeInput = {
    counterpartUserId,
    reason: text(data, "reason"),
    sourceDate: text(data, "source_date"),
    sourceShiftCode: text(data, "source_shift_code"),
    targetDate: text(data, "target_date"),
    targetShiftCode: text(data, "target_shift_code"),
  };
  const fieldProblem = checkShiftExchangeFields(input);
  if (fieldProblem) {
    return { ok: false, message: fieldProblem };
  }
  if (!(input.sourceShiftCode && input.targetShiftCode)) {
    return { ok: false, message: "Enter both shift codes." };
  }
  if (
    input.sourceShiftCode.length > SHIFT_CODE_MAX_LENGTH ||
    input.targetShiftCode.length > SHIFT_CODE_MAX_LENGTH ||
    input.reason.length > SHIFT_EXCHANGE_REASON_MAX_LENGTH
  ) {
    return { ok: false, message: "One of the answers is too long." };
  }
  return { ok: true, input };
}

/** The saved signature version the person agreed to apply, or the message to show. */
function readSignature(
  data: FormData
): { ok: true; version: string } | { ok: false; message: string } {
  const version = text(data, "signature_version");
  if (!version) {
    return {
      ok: false,
      message: "Save your signature before you send a shift exchange.",
    };
  }
  if (!isUuid(version) || data.get("sign_consent") !== "on") {
    return {
      ok: false,
      message: "Tick the box to sign this exchange with your saved signature.",
    };
  }
  return { ok: true, version };
}

/**
 * File a shift exchange for the signed-in person. The organisation comes from
 * the slug and is checked against the person's own list; the requester is the
 * session user, the department comes from their own employment read again
 * here, and the colleague must be on that department's own member list, never
 * taken on trust from the form. The signing consent sends the saved signature
 * version the page showed. The API decides every rule beyond these shapes.
 */
export async function fileShiftExchangeAction(
  orgSlug: string,
  _previous: ShiftExchangeState,
  data: FormData
): Promise<ShiftExchangeState> {
  const state = await fileExchange(orgSlug, data);
  return state.status === "error"
    ? { ...state, sent: sentFields(data, KEPT) }
    : state;
}

async function fileExchange(
  orgSlug: string,
  data: FormData
): Promise<ShiftExchangeState> {
  const session = await requireSession(`/${orgSlug}/forms/shift-exchange`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }

  const read = readExchange(data, session.userId);
  if (!read.ok) {
    return { status: "error", message: read.message };
  }
  const signature = readSignature(data);
  if (!signature.ok) {
    return { status: "error", message: signature.message };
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

  const colleagues = await loadCoApproverChoices(
    session.accessToken,
    departmentId,
    session.userId
  );
  if (!colleagues.ok) {
    return {
      status: "error",
      message: colleagues.reason === "unavailable" ? TRY_AGAIN : NO_ACCESS,
    };
  }
  if (
    !colleagues.choices.some(
      (choice) => choice.userId === read.input.counterpartUserId
    )
  ) {
    return {
      status: "error",
      message: "Choose a colleague from your own department.",
    };
  }

  const outcome = await submitShiftExchange(session.accessToken, {
    ...read.input,
    departmentId,
    requestId: requestId(data),
    signatureVersion: signature.version,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/forms/shift-exchange`);
    return {
      status: "done",
      message:
        "Your shift exchange was sent. Your colleague and the approvers must agree before it takes effect.",
    };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "invalid") {
    return {
      status: "error",
      message: "Check the days, shifts and colleague.",
    };
  }
  return { status: "error", message: NO_ANSWER };
}
