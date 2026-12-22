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
  parsePairingFields,
  parseRowId,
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
const GONE = 410;
const TOO_MANY = 429;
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
  if (status === TOO_MANY) {
    return "No code was made: too many requests in a short time. Wait a minute, then try again.";
  }
  return "The code could not be made. Try again.";
}

/** A 5xx, a timeout or a lost connection: the code may exist, but nobody has it. */
const UNCERTAIN_CODE =
  "No code is shown, because the server gave no clear answer. One may have been made: cancel it under Unused codes, or let it expire on its own. Then try again.";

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
    // The new code joins the unused ones below the form.
    revalidatePath("/devices");
    return {
      status: "created",
      id: made.id,
      code: made.code,
      lifetimeMs: Date.parse(made.expires_at) - Date.parse(made.created_at),
      expiresText: grenadaTime(made.expires_at, new Date()),
      label: made.label,
    };
  } catch (error) {
    if (stepUpRequired(error)) return { status: "step-up" };
    if (!isAuthApiError(error)) {
      // A fixed error: a parser's message can quote the answer, which holds the code.
      reportError(
        new Error("Making a pairing code got no usable answer from the API"),
        "admin-devices"
      );
      revalidatePath("/devices");
      return refused(UNCERTAIN_CODE);
    }
    if (error.status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    if (error.status >= SERVER_ERROR) {
      reportError(error, "admin-devices");
      revalidatePath("/devices");
      return refused(UNCERTAIN_CODE);
    }
    if (error.status === FORBIDDEN && TWO_STEP_DETAIL.test(error.detail)) {
      return refused(`No code was made. ${TWO_STEP_TEXT}`);
    }
    return refused(refusalMessage(error.status));
  }
}

type Notice = RowResult["notice"];

/** What a refused revoke or cancel says; the words that differ come from the caller. */
function failureNotice(
  error: unknown,
  words: Record<"missing" | "forbidden" | "failed", Notice> &
    Partial<Record<"conflict" | "gone", Notice>>
): Notice {
  if (stepUpRequired(error)) return STEP_UP_NOTICE;
  const failure = isAuthApiError(error) ? error : undefined;
  const status = failure?.status;
  if (status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
  if (status === NOT_FOUND) return words.missing;
  if (status === CONFLICT && words.conflict) return words.conflict;
  if (status === GONE && words.gone) return words.gone;
  if (status === TOO_MANY) return "too-many";
  if (status === FORBIDDEN) {
    return TWO_STEP_DETAIL.test(failure?.detail ?? "")
      ? "two-step"
      : words.forbidden;
  }
  reportError(error, "admin-devices");
  // No status is a timeout or a lost connection.
  return status === undefined || status >= SERVER_ERROR
    ? "unconfirmed"
    : words.failed;
}

async function revokeNotice(
  accessToken: string,
  deviceId: string
): Promise<Notice> {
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
  const deviceId = parseRowId(String(formData.get("device_id") ?? ""));
  if (!deviceId) return { notice: "device-missing" };
  const notice = await revokeNotice(gate.accessToken, deviceId);
  // Read the list again when it has, or may have, changed.
  if (notice === "device-revoked" || notice === "unconfirmed") {
    revalidatePath("/devices");
  }
  return { notice };
}

/** Never reads the list again: `UnusedCodeRow` says why. */
export async function cancelPairingCodeAction(
  formData: FormData
): Promise<RowResult> {
  const gate = await requireGate("/devices");
  if (gate.status !== "staff" || !canOpen(gate, DEVICES_REVOKE_KEY)) {
    return { notice: "code-forbidden" };
  }
  const codeId = parseRowId(String(formData.get("code_id") ?? ""));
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
        conflict: "code-used",
        gone: "code-ended",
      }),
    };
  }
}
