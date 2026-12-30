"use server";

import type { StaffInvitationPublic } from "@barrelsgd/api-client";
import { readStaffInvitation } from "@/lib/modern-auth";
import { reportError } from "@/lib/report-error";
import { isAuthApiError } from "@/lib/session";

export type InvitationRead =
  | { readonly status: "ok"; readonly invitation: StaffInvitationPublic }
  | { readonly status: "ended" }
  | { readonly status: "unavailable" };

/** Who added the person, where and as what. The token travels in the body only. */
export async function readInvitationAction(
  token: string
): Promise<InvitationRead> {
  if (typeof token !== "string" || token.length < 32 || token.length > 200) {
    return { status: "ended" };
  }
  try {
    return { invitation: await readStaffInvitation({ token }), status: "ok" };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 400) {
      return { status: "ended" };
    }
    reportError(error, "auth-staff-invitation");
    return { status: "unavailable" };
  }
}
