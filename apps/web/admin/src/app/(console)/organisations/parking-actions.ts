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
  parseParkingPage,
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
  notice: ParkingNoticeCode,
  page = 1
): never {
  revalidatePath(path);
  const list = page > 1 ? `&parking_page=${page}` : "";
  redirect(`${path}?notice=${notice}${list}#parking-heading`);
}

async function perform(
  path: `/organisations/${string}`,
  run: () => Promise<ParkingNoticeCode>,
  page?: number
): Promise<never> {
  let notice: ParkingNoticeCode;
  try {
    notice = await run();
  } catch (error) {
    // ADR-0070: the page shows the code form at the top; no anchor.
    if (stepUpRequired(error)) redirect(`${path}?notice=${STEP_UP_NOTICE}`);
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) redirect("/signin?sign_in=expired");
    const expected = parkingNoticeForError(error.status, error.detail);
    if (!expected) reportError(error, "admin-parking");
    notice = expected ?? "parking-failed";
  }
  return finish(path, notice, page);
}

export async function addParkingMemberAction(
  formData: FormData
): Promise<never> {
  const { id, path, token } = await target(formData);
  const parsed = parseParkingAdd(formData);
  if (!parsed.ok) return finish(path, "parking-invalid");
  return await perform(path, async () => {
    const added = await addParkingMember(token, id, parsed.value);
    return added.can_sign_in ? "parking-added" : "parking-added-no-sign-in";
  });
}

export async function setParkingAccessAction(
  formData: FormData
): Promise<never> {
  const { id, path, token } = await target(formData);
  const page = parseParkingPage(formData.get("parking_page"));
  const membershipId = parseMembershipId(
    String(formData.get("membership_id") ?? "")
  );
  const parsed = parseParkingAccess(formData);
  if (!(membershipId && parsed.ok)) {
    return finish(path, "parking-invalid", page);
  }
  return await perform(
    path,
    async () => {
      await setParkingAccess(token, id, membershipId, parsed.value);
      return "parking-changed";
    },
    page
  );
}
