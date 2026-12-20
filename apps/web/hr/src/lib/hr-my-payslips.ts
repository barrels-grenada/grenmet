import "server-only";
import type { PayslipsPublic } from "@barrelsgd/api-client";
import { hrListMyPayslipsStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type MyPayslipsLoad =
  | { ok: true; list: PayslipsPublic }
  /**
   * The API refused: no payslip permission, or the session has not passed
   * two-step verification. Expected, not reported.
   */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own issued payslips (`GET /hr/payroll/me/payslips`).
 * The route has no organisation filter and returns the caller's own payslips
 * only; it needs `hr.payroll.read.self` and a two-step-verified session.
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
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-my-payslips");
    return { ok: false, reason: "unavailable" };
  }
}
