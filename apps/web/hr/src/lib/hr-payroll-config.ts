import "server-only";

import type { ClientInstance } from "@barrelsgd/api-client";
import {
  hrGetPayrollExportSettingsStatus200Schema,
  hrListEmployeeBasicPayStatus200Schema,
  hrListEmployeeDeductionsStatus200Schema,
  hrListEmployeePayProfilesStatus200Schema,
  hrListPayItemRatesStatus200Schema,
  hrListPayItemsStatus200Schema,
  hrListStatutoryTablesStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch, requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * One payroll configuration read. Money is returned as the API sends it and is
 * never logged or reported.
 */
export type PayrollRead<T> =
  | { ok: true; data: T }
  /** FastAPI refused (403) or the organisation is not visible (404). Not reported. */
  | { ok: false; reason: "not-granted" }
  /** The API wants a fresh two-step verification. Not reported. */
  | { ok: false; reason: "step-up" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

const STEP_UP = /two-step verification|authenticator/iu;

async function settle<T>(
  errorId: string,
  read: () => Promise<T>
): Promise<PayrollRead<T>> {
  try {
    return { ok: true, data: await read() };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (
        error.status === 403 &&
        (error.code === "step_up_required" || STEP_UP.test(error.detail))
      ) {
        return { ok: false, reason: "step-up" };
      }
      if (error.status === 403 || error.status === 404) {
        return { ok: false, reason: "not-granted" };
      }
    }
    reportError(error, errorId);
    return { ok: false, reason: "unavailable" };
  }
}

function readConfig<T>(
  accessToken: string,
  path: string,
  query: Record<string, string>,
  parse: (payload: unknown) => T,
  errorId: string
): Promise<PayrollRead<T>> {
  return settle(errorId, () =>
    authApiFetch(
      getAuthConfig(),
      `${path}?${new URLSearchParams(query)}`,
      { parse },
      { accessToken }
    )
  );
}

/** One generated payroll operation with the person's token, for this request only. */
export function loadPayroll<T>(
  errorId: string,
  accessToken: string,
  read: (client: ClientInstance) => Promise<T>,
  timeoutMs?: number
): Promise<PayrollRead<T>> {
  return settle(errorId, async () =>
    read(await requestApiClient(getAuthConfig(), { accessToken, timeoutMs }))
  );
}

function org(organisationId: string) {
  return { organisation_id: organisationId };
}

/**
 * Pay rates screen: dated basic pay and item rates
 * (`GET /hr/payroll/basic-pay`, `/rates`), with the pay item names
 * (`/items`). Rates and basic pay need organisation-wide
 * `hr.payroll.read.amounts` or `hr.payroll.rates.manage`; the API decides.
 */
export async function loadPayRates(
  accessToken: string,
  organisationId: string
) {
  const [basicPay, rates, items] = await Promise.all([
    readConfig(
      accessToken,
      "/hr/payroll/basic-pay",
      org(organisationId),
      (p) => hrListEmployeeBasicPayStatus200Schema.parse(p),
      "hr-payroll-basic-pay"
    ),
    readConfig(
      accessToken,
      "/hr/payroll/rates",
      org(organisationId),
      (p) => hrListPayItemRatesStatus200Schema.parse(p),
      "hr-payroll-rates"
    ),
    readConfig(
      accessToken,
      "/hr/payroll/items",
      org(organisationId),
      (p) => hrListPayItemsStatus200Schema.parse(p),
      "hr-payroll-items"
    ),
  ]);
  return { basicPay, rates, items };
}

/**
 * Pay tables screen: tax, social insurance and deduction types
 * (`GET /hr/payroll/statutory-tables`), employee deduction enrolments
 * (`/employee-deductions`) and the pay profiles that give the people's names
 * (`/profiles`, capped at 500).
 */
export async function loadPayTables(
  accessToken: string,
  organisationId: string
) {
  const [tables, enrolments, profiles] = await Promise.all([
    readConfig(
      accessToken,
      "/hr/payroll/statutory-tables",
      org(organisationId),
      (p) => hrListStatutoryTablesStatus200Schema.parse(p),
      "hr-payroll-tables"
    ),
    readConfig(
      accessToken,
      "/hr/payroll/employee-deductions",
      org(organisationId),
      (p) => hrListEmployeeDeductionsStatus200Schema.parse(p),
      "hr-payroll-enrolments"
    ),
    readConfig(
      accessToken,
      "/hr/payroll/profiles",
      { ...org(organisationId), limit: "500" },
      (p) => hrListEmployeePayProfilesStatus200Schema.parse(p),
      "hr-payroll-profiles"
    ),
  ]);
  return { tables, enrolments, profiles };
}

/** Bank file columns and GL codes (`GET /hr/payroll/export-settings`, `hr.payroll.export`). */
export function loadExportSettings(
  accessToken: string,
  organisationId: string
) {
  return readConfig(
    accessToken,
    "/hr/payroll/export-settings",
    org(organisationId),
    (p) => hrGetPayrollExportSettingsStatus200Schema.parse(p),
    "hr-payroll-export-settings"
  );
}
