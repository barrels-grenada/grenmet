"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { revokeApiKey } from "@/lib/api";
import type { ApiKeyNoticeCode } from "@/lib/api-key-form";
import { parseApiKeyId } from "@/lib/api-key-form";
import { parseOrganisationId } from "@/lib/organisation-form";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

// Revoke only. Creating and rotating keys is an organisation-admin action
// (org zone) because the one-time secret must go to that admin, not to staff.

const NOT_FOUND = 404;

function detailPath(id: string): `/organisations/${string}` {
  return `/organisations/${encodeURIComponent(id)}`;
}

type RevokeNotice = ApiKeyNoticeCode | typeof STEP_UP_NOTICE;

/** Revokes one key and returns the notice to show. Only a server fault is reported. */
async function revokeNotice(
  token: string,
  keyId: string
): Promise<RevokeNotice> {
  try {
    await revokeApiKey(token, keyId);
    return "key-revoked";
  } catch (error) {
    if (stepUpRequired(error)) return STEP_UP_NOTICE;
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) redirect("/signin?sign_in=expired");
    if (error.status === NOT_FOUND) return "key-missing";
    reportError(error, "admin-api-keys");
    return "key-failed";
  }
}

export async function revokeApiKeyAction(formData: FormData): Promise<never> {
  const id = parseOrganisationId(String(formData.get("organisation_id") ?? ""));
  if (!id) redirect("/organisations");
  const gate = await requireGate(detailPath(id));
  if (gate.status !== "staff") redirect("/");
  const keyId = parseApiKeyId(String(formData.get("key_id") ?? ""));
  const notice = keyId
    ? await revokeNotice(gate.accessToken, keyId)
    : "key-missing";
  revalidatePath(detailPath(id));
  // A step-up lands at the top of the page, where its form is; no anchor.
  if (notice === STEP_UP_NOTICE) {
    redirect(`${detailPath(id)}?notice=${STEP_UP_NOTICE}`);
  }
  redirect(`${detailPath(id)}?notice=${notice}#api-keys-heading`);
}
