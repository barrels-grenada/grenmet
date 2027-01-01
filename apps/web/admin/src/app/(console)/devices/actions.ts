"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { canOpen } from "@/lib/console-access";
import { parseOrganisationId } from "@/lib/organisation-form";
import type { PairingResult, RevokeResult } from "@/lib/push-agents";
import {
  DEVICES_PAIR_KEY,
  DEVICES_REVOKE_KEY,
  grenadaTime,
  parsePairingFields,
  parsePushAgentId,
  STATION_USE,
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
      ...(fields.station
        ? { purpose: STATION_USE, binding_id: fields.station }
        : {}),
    });
    revalidatePath("/devices");
    return {
      status: "created",
      code: made.code,
      id: made.id,
      lifetimeMs: Date.parse(made.expires_at) - Date.parse(made.created_at),
      expiresText: grenadaTime(made.expires_at, new Date()),
      label: made.label,
      station: made.binding_id ?? undefined,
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

async function revokeNotice(
  accessToken: string,
  deviceId: string
): Promise<RevokeResult["notice"]> {
  try {
    await revokeDevice(accessToken, deviceId);
    return "device-revoked";
  } catch (error) {
    if (stepUpRequired(error)) return STEP_UP_NOTICE;
    const failure = isAuthApiError(error) ? error : undefined;
    const status = failure?.status;
    if (status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    if (status === NOT_FOUND) return "device-missing";
    if (status === FORBIDDEN) {
      return TWO_STEP_DETAIL.test(failure?.detail ?? "")
        ? "device-two-step"
        : "device-forbidden";
    }
    reportError(error, "admin-devices");
    // No status is a timeout or a lost connection.
    return status === undefined || status >= SERVER_ERROR
      ? "device-unconfirmed"
      : "device-failed";
  }
}

/**
 * Answers rather than redirecting: a redirect rebuilds the page, which would throw
 * away an open pairing code and move the person from the row they acted on.
 */
export async function revokeDeviceAction(
  formData: FormData
): Promise<RevokeResult> {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff" || !canOpen(gate, DEVICES_REVOKE_KEY)) {
    return { notice: "device-forbidden" };
  }
  const deviceId = parsePushAgentId(String(formData.get("device_id") ?? ""));
  if (!deviceId) return { notice: "device-missing" };
  const notice = await revokeNotice(gate.accessToken, deviceId);
  // Read the list again when it has, or may have, changed.
  if (notice === "device-revoked" || notice === "device-unconfirmed") {
    revalidatePath("/devices");
  }
  return { notice };
}

type Cancellation =
  | { status: "cancelled" | "step-up" }
  | { status: "failed"; message: string };

const CODE_MISSING =
  "This code is unavailable. Reload the page to check the list.";
const CODE_FORBIDDEN = "You cannot cancel pairing codes.";

/** What to say when the API refused the cancellation; null when it gave no clear answer. */
function cancelRefusal(error: unknown): string | null {
  if (!isAuthApiError(error)) return null;
  if (error.status === NOT_FOUND) return CODE_MISSING;
  if (error.status === CONFLICT) return "This code has already been used.";
  if (error.status !== FORBIDDEN) return null;
  return TWO_STEP_DETAIL.test(error.detail) ? TWO_STEP_TEXT : CODE_FORBIDDEN;
}

export async function cancelPairingCodeAction(
  formData: FormData
): Promise<Cancellation> {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff" || !canOpen(gate, DEVICES_REVOKE_KEY)) {
    return { status: "failed", message: CODE_FORBIDDEN };
  }
  const id = parsePushAgentId(String(formData.get("code_id") ?? ""));
  if (!id) return { status: "failed", message: CODE_MISSING };
  try {
    await cancelPairingCode(gate.accessToken, id);
    return { status: "cancelled" };
  } catch (error) {
    if (stepUpRequired(error)) return { status: "step-up" };
    if (isAuthApiError(error) && error.status === UNAUTHORIZED) {
      redirect("/signin?sign_in=expired");
    }
    const refusal = cancelRefusal(error);
    if (refusal) return { status: "failed", message: refusal };
    reportError(error, "admin-devices");
    return {
      status: "failed",
      message:
        "We couldn't confirm the cancellation. Reload the page to check the list.",
    };
  }
}
