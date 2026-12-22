"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { canOpen } from "@/lib/console-access";
import { parseOrganisationId } from "@/lib/organisation-form";
import type { DeviceNoticeCode, PairingResult } from "@/lib/push-agents";
import {
  DEVICES_PAIR_KEY,
  DEVICES_REVOKE_KEY,
  grenadaTime,
  pageNumber,
  parseDeviceId,
  parsePairingFields,
} from "@/lib/push-agents";
import { createPairingCode, revokeDevice } from "@/lib/push-agents-api";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

// FastAPI re-checks the key and the step-up on every call. The pairing code is only
// ever in the returned value: never logged, reported, stored or put in an address.

const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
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
    return refused(refusalMessage(error.status));
  }
}

type RevokeNotice = DeviceNoticeCode | typeof STEP_UP_NOTICE;

async function revokeNotice(
  accessToken: string,
  deviceId: string
): Promise<RevokeNotice> {
  try {
    await revokeDevice(accessToken, deviceId);
    return "device-revoked";
  } catch (error) {
    if (stepUpRequired(error)) return STEP_UP_NOTICE;
    const status = isAuthApiError(error) ? error.status : undefined;
    if (status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    if (status === NOT_FOUND) return "device-missing";
    if (status === FORBIDDEN) return "device-forbidden";
    reportError(error, "admin-devices");
    // No status is a timeout or a lost connection.
    return status === undefined || status >= SERVER_ERROR
      ? "device-unconfirmed"
      : "device-failed";
  }
}

export async function revokeDeviceAction(formData: FormData): Promise<never> {
  const organisationId = parseOrganisationId(
    String(formData.get("organisation_id") ?? "")
  );
  if (!organisationId) redirect("/devices");
  const gate = await requireGate("/devices");
  if (gate.status !== "staff") redirect("/");
  const deviceId = parseDeviceId(String(formData.get("device_id") ?? ""));
  let notice: RevokeNotice = "device-forbidden";
  if (canOpen(gate, DEVICES_REVOKE_KEY)) {
    notice = deviceId
      ? await revokeNotice(gate.accessToken, deviceId)
      : "device-missing";
  }
  revalidatePath("/devices");
  const query = new URLSearchParams({ organisation: organisationId });
  const page = pageNumber(String(formData.get("page") ?? ""));
  if (page > 1) query.set("page", String(page));
  query.set("notice", notice);
  redirect(`/devices?${query}` as Route);
}
