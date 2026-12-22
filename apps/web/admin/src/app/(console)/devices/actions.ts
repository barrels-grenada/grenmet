"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { canOpen } from "@/lib/console-access";
import { parseOrganisationId } from "@/lib/organisation-form";
import type { PairingResult, RowResult } from "@/lib/push-agents";
import {
  DEVICES_PAIR_KEY,
  DEVICES_REVOKE_KEY,
  grenadaTime,
  parseCodeId,
  parseDeviceId,
  parsePairingFields,
  TWO_STEP_DETAIL,
  TWO_STEP_TEXT,
} from "@/lib/push-agents";
import {
  cancelPairingCode,
  createPairingCode,
  revokeDevice,
} from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

// FastAPI re-checks the key and the step-up on every call. The pairing code is only
// ever in the returned value: never logged, reported, stored or put in an address.

const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const CONFLICT = 409;
const SERVER_ERROR = 500;

function refused(message: string): PairingResult {
  return { status: "refused", message };
}

function refusalMessage(status: number): string {
  if (status === FORBIDDEN) {
    return "No code was made. The organisation is suspended, or you are not allowed to pair devices.";
  }
  if (status === NOT_FOUND) {
    return "No code was made. Pairing is switched off on the server, or the organisation no longer exists.";
  }
  return "The code could not be made. Try again.";
}

export async function createPairingCodeAction(
  formData: FormData
): Promise<PairingResult> {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff" || !canOpen(gate, DEVICES_PAIR_KEY)) {
    return refused("You are not allowed to pair devices. Nothing was changed.");
  }
  const organisationId = parseOrganisationId(
    String(formData.get("organisation_id") ?? "")
  );
  if (!organisationId) return refused("Choose an organisation first.");
  const fields = parsePairingFields(formData);
  if (!fields.ok) return refused(fields.message);

  try {
    const made = await createPairingCode(gate.accessToken, {
      organisation_id: organisationId,
      label: fields.label,
      expires_in_minutes: fields.minutes,
    });
    // The list of unused codes gains a row; the form keeps its own state.
    revalidatePath("/devices");
    return {
      status: "created",
      code: made.code,
      lifetimeMs: Date.parse(made.expires_at) - Date.parse(made.created_at),
      expiresText: grenadaTime(made.expires_at, new Date()),
      label: made.label,
    };
  } catch (error) {
    if (stepUpRequired(error)) return { status: "step-up" };
    if (!isAuthApiError(error)) throw error;
    if (error.status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    if (error.status >= SERVER_ERROR) reportError(error, "admin-devices");
    if (error.status === FORBIDDEN && TWO_STEP_DETAIL.test(error.detail)) {
      return refused(`No code was made. ${TWO_STEP_TEXT}`);
    }
    return refused(refusalMessage(error.status));
  }
}

/** What a refused revoke or cancel says; `missing`, `forbidden` and `failed` differ. */
function failureNotice(
  error: unknown,
  words: {
    missing: RowResult["notice"];
    forbidden: RowResult["notice"];
    failed: RowResult["notice"];
  }
): RowResult["notice"] {
  if (stepUpRequired(error)) return STEP_UP_NOTICE;
  const failure = isAuthApiError(error) ? error : undefined;
  const status = failure?.status;
  if (status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
  if (status === NOT_FOUND) return words.missing;
  if (status === CONFLICT) return "code-used";
  if (status === FORBIDDEN) {
    return TWO_STEP_DETAIL.test(failure?.detail ?? "")
      ? "device-two-step"
      : words.forbidden;
  }
  reportError(error, "admin-devices");
  // No status is a timeout or a lost connection.
  return status === undefined || status >= SERVER_ERROR
    ? "device-unconfirmed"
    : words.failed;
}

async function revokeNotice(
  accessToken: string,
  deviceId: string
): Promise<RowResult["notice"]> {
  try {
    await revokeDevice(accessToken, deviceId);
    return "device-revoked";
  } catch (error) {
    return failureNotice(error, {
      missing: "device-missing",
      forbidden: "device-forbidden",
      failed: "device-failed",
    });
  }
}

/**
 * Answers rather than redirecting: a redirect rebuilds the page, which would throw
 * away an open pairing code and move the person from the row they acted on.
 */
export async function revokeDeviceAction(
  formData: FormData
): Promise<RowResult> {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff" || !canOpen(gate, DEVICES_REVOKE_KEY)) {
    return { notice: "device-forbidden" };
  }
  const deviceId = parseDeviceId(String(formData.get("device_id") ?? ""));
  if (!deviceId) return { notice: "device-missing" };
  const notice = await revokeNotice(gate.accessToken, deviceId);
  // Read the list again when it has, or may have, changed.
  if (notice === "device-revoked" || notice === "device-unconfirmed") {
    revalidatePath("/devices");
  }
  return { notice };
}

/**
 * No re-read: the row would leave the list while its dialog is closing, and take
 * the answer with it. It goes on the next refresh.
 */
export async function cancelPairingCodeAction(
  formData: FormData
): Promise<RowResult> {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff" || !canOpen(gate, DEVICES_PAIR_KEY)) {
    return { notice: "code-forbidden" };
  }
  const codeId = parseCodeId(String(formData.get("code_id") ?? ""));
  if (!codeId) return { notice: "code-missing" };
  try {
    await cancelPairingCode(gate.accessToken, codeId);
    return { notice: "code-cancelled" };
  } catch (error) {
    return {
      notice: failureNotice(error, {
        missing: "code-missing",
        forbidden: "code-forbidden",
        failed: "code-failed",
      }),
    };
  }
}
