"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addParkingMember, setParkingAccess } from "@/lib/api";
import { parseMembershipId } from "@/lib/member-form";
import { parseOrganisationId } from "@/lib/organisation-form";
import type { ParkingNoticeCode } from "@/lib/parking-form";
import {
  parkingNoticeForError,
  parseParkingAccess,
  parseParkingAdd,
} from "@/lib/parking-form";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

// Same pattern as printix-actions.ts: check the staff gate again, validate, send it to
// FastAPI (which owns every rule) and redirect with a fixed notice code.

async function target(
  formData: FormData
): Promise<{ id: string; path: `/organisations/${string}`; token: string }> {
  const id = parseOrganisationId(String(formData.get("organisation_id") ?? ""));
  if (!id) redirect("/organisations");
  const path = `/organisations/${encodeURIComponent(id)}` as const;
  const gate = await requireGate(path);
  if (gate.status !== "staff") redirect("/");
  return { id, path, token: gate.accessToken };
}

function finish(
  path: `/organisations/${string}`,
  notice: ParkingNoticeCode
): never {
  revalidatePath(path);
  redirect(`${path}?notice=${notice}#parking-heading`);
}

async function perform(
  path: `/organisations/${string}`,
  success: ParkingNoticeCode,
  run: () => Promise<unknown>
): Promise<never> {
  let notice = success;
  try {
    await run();
  } catch (error) {
    // ADR-0070: the page shows the code form at the top; no anchor.
    if (stepUpRequired(error)) redirect(`${path}?notice=${STEP_UP_NOTICE}`);
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) redirect("/signin?sign_in=expired");
    const expected = parkingNoticeForError(error.status, error.detail);
    if (!expected) reportError(error, "admin-parking");
    notice = expected ?? "parking-failed";
  }
  return finish(path, notice);
}

export async function addParkingMemberAction(
  formData: FormData
): Promise<never> {
  const { id, path, token } = await target(formData);
  const parsed = parseParkingAdd(formData);
  if (!parsed.ok) return finish(path, "parking-invalid");
  return await perform(path, "parking-added", () =>
    addParkingMember(token, id, parsed.value)
  );
}

export async function setParkingAccessAction(
  formData: FormData
): Promise<never> {
  const { id, path, token } = await target(formData);
  const membershipId = parseMembershipId(
    String(formData.get("membership_id") ?? "")
  );
  const parsed = parseParkingAccess(formData);
  if (!(membershipId && parsed.ok)) return finish(path, "parking-invalid");
  return await perform(path, "parking-changed", () =>
    setParkingAccess(token, id, membershipId, parsed.value)
  );
}
