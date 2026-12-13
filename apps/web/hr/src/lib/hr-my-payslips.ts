import "server-only";

import {
  hrListMyPayslipsStatus200Schema,
  type PayslipsPublic,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type MyPayslipsLoad =
  | { ok: true; list: PayslipsPublic }
  /** The session needs a fresh two-step sign-in. Expected, not reported. */
  | { ok: false; reason: "step-up" }
  /** The API refused the read. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

const STEP_UP_DETAIL =
  /two-step verification|sign in again with your authenticator/iu;

/**
 * The signed-in person's own issued payslips (`GET /hr/payroll/me/payslips`). The API
 * needs `hr.payroll.read.self` and a two-step verified session, and returns the
 * caller's records only.
 */
export async function loadMyPayslips(
  accessToken: string
): Promise<MyPayslipsLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      "/hr/payroll/me/payslips",
      {
        parse: (payload: unknown) =>
          hrListMyPayslipsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, list };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return {
        ok: false,
        reason:
          error.code === "step_up_required" || STEP_UP_DETAIL.test(error.detail)
            ? "step-up"
            : "not-granted",
      };
    }
    reportError(error, "hr-my-payslips");
    return { ok: false, reason: "unavailable" };
  }
}
