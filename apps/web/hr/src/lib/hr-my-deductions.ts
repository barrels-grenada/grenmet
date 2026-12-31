import "server-only";
import type { MyDeductionPublic } from "@barrelsgd/api-client";
import {
  hrConfirmMyDeduction,
  hrConfirmMyDeductionStatus200Schema,
  hrListMyDeductionsStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type MyDeductionsLoad =
  | { ok: true; deductions: MyDeductionPublic[] }
  /** The API refused: no `hr.payroll.read.self`. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own deductions (`GET /hr/payroll/me/deductions`):
 * which are set up and whether each is confirmed. No amounts, so unlike
 * payslips it needs no two-step verification.
 */
export async function loadMyDeductions(
  accessToken: string
): Promise<MyDeductionsLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      "/hr/payroll/me/deductions",
      {
        parse: (payload: unknown) =>
          hrListMyDeductionsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, deductions: list.data };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-my-deductions");
    return { ok: false, reason: "unavailable" };
  }
}

/** Confirm an own deduction, which is only then taken from the pay. */
export function confirmMyDeduction(
  accessToken: string,
  deductionId: string
): Promise<WriteOutcome<MyDeductionPublic[]>> {
  return sendHr(
    "hr-my-deduction-confirm",
    accessToken,
    async (client) =>
      hrConfirmMyDeductionStatus200Schema.parse(
        await hrConfirmMyDeduction({
          client,
          path: { deduction_id: deductionId },
        }).unwrap()
      ).data
  );
}
