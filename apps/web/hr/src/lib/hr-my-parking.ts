import "server-only";
import type { ParkingPermitListPublic } from "@barrelsgd/api-client";
import { hrGetParkingPermitsStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export const PARKING_PAGE_SIZE = 20;

export type MyParkingLoad =
  | { ok: true; list: ParkingPermitListPublic }
  /** The API refused the read. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own parking applications
 * (`GET /hr/parking-permits` without `department_id`). The route has no
 * organisation filter and returns only permits the caller holds or submitted.
 */
export async function loadMyParking(
  accessToken: string,
  page: number
): Promise<MyParkingLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      `/hr/parking-permits?${new URLSearchParams({
        page: String(page),
        size: String(PARKING_PAGE_SIZE),
      })}`,
      {
        parse: (payload: unknown) =>
          hrGetParkingPermitsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, list };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-my-parking");
    return { ok: false, reason: "unavailable" };
  }
}
