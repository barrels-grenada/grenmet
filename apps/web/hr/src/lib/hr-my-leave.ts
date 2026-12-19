import "server-only";
import type { LeaveRequestListPublic } from "@barrelsgd/api-client";
import { hrGetMyLeaveRequestsStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type MyLeaveLoad =
  | { ok: true; list: LeaveRequestListPublic }
  /** No live employment in this organisation. Expected, not reported. */
  | { ok: false; reason: "not-employed" }
  /** The API refused the read. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own leave requests in one organisation
 * (`GET /hr/leave-requests/me`). The caller must have validated
 * `organisationId` with `resolveOrganisationAccess`; the API only ever returns
 * the caller's own records.
 */
export async function loadMyLeaveRequests(
  accessToken: string,
  organisationId: string
): Promise<MyLeaveLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      `/hr/leave-requests/me?${new URLSearchParams({ organisation_id: organisationId, size: "50" })}`,
      {
        parse: (payload: unknown) =>
          hrGetMyLeaveRequestsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, list };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 404) {
        return { ok: false, reason: "not-employed" };
      }
      if (error.status === 403) {
        return { ok: false, reason: "not-granted" };
      }
    }
    reportError(error, "hr-my-leave");
    return { ok: false, reason: "unavailable" };
  }
}
