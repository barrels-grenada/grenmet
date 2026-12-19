import "server-only";
import type { PayPeriodPublic } from "@barrelsgd/api-client";
import { hrListPayPeriodsStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type PayPeriodsLoad =
  | { ok: true; periods: PayPeriodPublic[]; total: number }
  /**
   * FastAPI refused: no payroll permission in this organisation, or the
   * organisation is not one the person may see. Expected, not reported.
   */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The pay periods of one organisation, newest first
 * (`GET /hr/payroll/periods`). Any payroll permission in the organisation can
 * list them; the API decides. The list has no money: amounts need
 * `hr.payroll.read.amounts` and stay in the portal until their screen moves.
 */
export async function loadPayPeriods(
  accessToken: string,
  organisationId: string
): Promise<PayPeriodsLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      `/hr/payroll/periods?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          hrListPayPeriodsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, periods: list.data, total: list.count };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-payroll-periods");
    return { ok: false, reason: "unavailable" };
  }
}
