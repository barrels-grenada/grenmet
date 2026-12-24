import "server-only";
import type { ShiftSwapRequestPublic } from "@barrelsgd/api-client";
import {
  hrCreateShiftSwapStatus201Schema,
  shiftSwapRequestCreateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type ShiftExchangeOutcome =
  | { ok: true; request: ShiftSwapRequestPublic }
  /** The API refused with a reason the person can act on (400, 403, 404, 409). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** The API rejected the values (422). */
  | { ok: false; reason: "invalid" }
  /** Any other failure. Reported without the person's details. */
  | { ok: false; reason: "unavailable" };

export interface ShiftExchangeFields {
  /** Chosen from the person's own department list, re-read by the action. */
  counterpartUserId: string;
  /** From the person's own employment read, never from the form. */
  departmentId: string;
  reason: string;
  /** The id of the opened form: the API stores one form for each. */
  requestId: string | undefined;
  /** The saved signature version the person saw and agreed to apply. */
  signatureVersion: string;
  sourceDate: string;
  sourceShiftCode: string;
  targetDate: string;
  targetShiftCode: string;
}

const REFUSED = new Set([400, 403, 404, 409]);

/**
 * File a shift exchange for the signed-in person (`POST /hr/shift-swaps`,
 * submitted straight away, not a draft). The requester is always the session
 * user (the API sets it). The API checks `shift_swap.request.create.self`, that
 * both people work those shifts in the department, and the saved signature
 * version they agreed to apply. The counterpart becomes a required approver.
 */
export async function submitShiftExchange(
  accessToken: string,
  fields: ShiftExchangeFields
): Promise<ShiftExchangeOutcome> {
  try {
    const parsed = shiftSwapRequestCreateSchema.safeParse({
      counterpart_user_id: fields.counterpartUserId,
      department_id: fields.departmentId,
      swap_type: "TEMPORARY",
      source_date: fields.sourceDate,
      source_shift_code: fields.sourceShiftCode,
      target_date: fields.targetDate,
      target_shift_code: fields.targetShiftCode,
      effective_date: null,
      restoration_date: null,
      reason: fields.reason || null,
      co_approver_user_ids: [],
      signature_version: fields.signatureVersion,
      as_draft: false,
    });
    if (!parsed.success) {
      return { ok: false, reason: "invalid" };
    }
    const request = await authApiFetch(
      getAuthConfig(),
      "/hr/shift-swaps",
      {
        parse: (payload: unknown) =>
          hrCreateShiftSwapStatus201Schema.parse(payload),
      },
      {
        accessToken,
        method: "POST",
        body: parsed.data,
        idempotencyKey: fields.requestId,
      }
    );
    return { ok: true, request };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if (REFUSED.has(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    // Only the failure goes to Sentry; dates, shifts, reason and people never do.
    reportError(error, "hr-shift-exchange");
    return { ok: false, reason: "unavailable" };
  }
}
