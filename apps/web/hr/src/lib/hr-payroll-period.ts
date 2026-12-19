import "server-only";
import type { PayPeriodDetail } from "@barrelsgd/api-client";
import { hrGetPayPeriodStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type PayPeriodLoad =
  | { ok: true; detail: PayPeriodDetail }
  /**
   * FastAPI refused (403), the period does not exist (404), or it belongs to
   * another organisation than the one in the path. Expected, not reported,
   * and worded the same in every case.
   */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty period. */
  | { ok: false; reason: "unavailable" };

/**
 * One pay period (`GET /hr/payroll/periods/{id}`): status and quantities per
 * pay item, never money. The route has no organisation filter, so the period's
 * own organisation is compared with the one the slug resolved to; a period of
 * another organisation reads as not granted.
 */
export async function loadPayPeriod(
  accessToken: string,
  organisationId: string,
  periodId: string
): Promise<PayPeriodLoad> {
  try {
    const detail = await authApiFetch(
      getAuthConfig(),
      `/hr/payroll/periods/${encodeURIComponent(periodId)}`,
      {
        parse: (payload: unknown) =>
          hrGetPayPeriodStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    if (detail.period.organisation_id !== organisationId) {
      return { ok: false, reason: "not-granted" };
    }
    return { ok: true, detail };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404, 422].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-payroll-period");
    return { ok: false, reason: "unavailable" };
  }
}
