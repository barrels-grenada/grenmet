import "server-only";

import type {
  ClientInstance,
  PayCalendarCreate,
  PayLineManualCreate,
} from "@barrelsgd/api-client";
import {
  hrApprovePayPeriod,
  hrApprovePayPeriodForIssue,
  hrApprovePayPeriodForIssueStatus200Schema,
  hrApprovePayPeriodStatus200Schema,
  hrClosePayPeriod,
  hrClosePayPeriodStatus200Schema,
  hrComputePayPeriod,
  hrComputePayPeriodStatus200Schema,
  hrCreatePayCalendar,
  hrCreatePayCalendarStatus201Schema,
  hrCreatePayLine,
  hrCreatePayLineStatus201Schema,
  hrCreatePayPeriod,
  hrCreatePayPeriodStatus201Schema,
  hrDeletePayLine,
  hrExportBankTransferCsv,
  hrExportGlJournalCsv,
  hrExportPayPeriodCsv,
  hrGetPayPeriodSummary,
  hrGetPayPeriodSummaryStatus200Schema,
  hrListEmployeePayProfiles,
  hrListEmployeePayProfilesStatus200Schema,
  hrListPayCalendars,
  hrListPayCalendarsStatus200Schema,
  hrListPayItems,
  hrListPayItemsStatus200Schema,
  hrListPayLines,
  hrListPayLinesStatus200Schema,
  hrListPayrollDepartmentSettings,
  hrListPayrollDepartmentSettingsStatus200Schema,
  hrListPeriodPayslips,
  hrListPeriodPayslipsStatus200Schema,
  hrRefreshPayPeriodTableState,
  hrRefreshPayPeriodTableStateStatus200Schema,
  hrReturnPayPeriod,
  hrReturnPayPeriodStatus200Schema,
  hrSubmitPayPeriod,
  hrSubmitPayPeriodStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { loadPayroll } from "@/lib/hr-payroll-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr, writeFailureMessage } from "@/lib/hr-setup-write";
import { STEP_UP_MESSAGES } from "@/lib/hr-step-up";
import type { PayFile, PayFileReason } from "@/lib/pay-period-shared";
import { reportError } from "@/lib/report-error";

/**
 * Pay periods: reads and changes of the payroll screens. Amounts are returned as the API
 * sends them and are never logged or reported.
 */

/** Working out a whole organisation takes longer than a usual request. */
const LONG_MS = 60_000;

export const PAY_LINES_PER_PAGE = 50;

const NEEDS_TWO_STEP = /two-step verification|sign in again/iu;

export const CODE_RAN_OUT =
  "Not saved: your confirmation has run out. Load the page again and enter a new code first.";

/** Whether the API refused because the last confirmation is too old. */
export function wantsCode(outcome: WriteOutcome<unknown>): boolean {
  return (
    !outcome.ok && outcome.reason === "refused" && outcome.needsCode === true
  );
}

/** The API's sentence, or what to do when the sign-in lacks the second step or a fresh code. */
export function payFailure(
  outcome: Exclude<WriteOutcome<unknown>, { ok: true }>,
  noun: string
): string {
  if (wantsCode(outcome)) {
    return CODE_RAN_OUT;
  }
  const message = writeFailureMessage(outcome, noun);
  return NEEDS_TWO_STEP.test(message)
    ? STEP_UP_MESSAGES["sign-in-again"]
    : message;
}

export function loadPayCalendars(token: string, organisationId: string) {
  return loadPayroll("hr-payroll-calendars", token, (client) =>
    hrListPayCalendars({
      client,
      query: { organisation_id: organisationId },
      validator: { response: hrListPayCalendarsStatus200Schema },
    }).unwrap()
  );
}

/** The departments one of which approves the periods of a calendar. */
export function loadPayDepartments(token: string, organisationId: string) {
  return loadPayroll("hr-payroll-departments", token, (client) =>
    hrListPayrollDepartmentSettings({
      client,
      query: { organisation_id: organisationId },
      validator: { response: hrListPayrollDepartmentSettingsStatus200Schema },
    }).unwrap()
  );
}

export function loadPayLines(token: string, periodId: string, page: number) {
  return loadPayroll("hr-payroll-lines", token, (client) =>
    hrListPayLines({
      client,
      path: { period_id: periodId },
      query: {
        limit: PAY_LINES_PER_PAGE,
        skip: (page - 1) * PAY_LINES_PER_PAGE,
      },
      validator: { response: hrListPayLinesStatus200Schema },
    }).unwrap()
  );
}

/** The people and pay items a line can be entered by hand for. */
export function loadLineChoices(token: string, organisationId: string) {
  return loadPayroll("hr-payroll-line-choices", token, async (client) => {
    const query = { organisation_id: organisationId };
    const [items, people] = await Promise.all([
      hrListPayItems({
        client,
        query,
        validator: { response: hrListPayItemsStatus200Schema },
      }).unwrap(),
      hrListEmployeePayProfiles({
        client,
        query: { ...query, limit: 500 },
        validator: { response: hrListEmployeePayProfilesStatus200Schema },
      }).unwrap(),
    ]);
    return {
      items: items.data.filter(
        (item) => item.accepts_manual_lines && item.is_active
      ),
      people: people.data,
    };
  });
}

export function loadPaySummary(token: string, periodId: string) {
  return loadPayroll("hr-payroll-summary", token, (client) =>
    hrGetPayPeriodSummary({
      client,
      path: { period_id: periodId },
      validator: { response: hrGetPayPeriodSummaryStatus200Schema },
    }).unwrap()
  );
}

export function loadPeriodPayslips(token: string, periodId: string) {
  return loadPayroll("hr-payroll-payslips", token, (client) =>
    hrListPeriodPayslips({
      client,
      path: { period_id: periodId },
      validator: { response: hrListPeriodPayslipsStatus200Schema },
    }).unwrap()
  );
}

export function createPayCalendar(token: string, body: PayCalendarCreate) {
  return sendHr("hr-payroll-calendar-create", token, (client) =>
    hrCreatePayCalendar({
      body,
      client,
      validator: { response: hrCreatePayCalendarStatus201Schema },
    }).unwrap()
  );
}

export function openPayPeriod(
  token: string,
  calendarId: string,
  startDate: string
) {
  return sendHr("hr-payroll-period-create", token, (client) =>
    hrCreatePayPeriod({
      body: { calendar_id: calendarId, start_date: startDate },
      client,
      validator: { response: hrCreatePayPeriodStatus201Schema },
    }).unwrap()
  );
}

export function addPayLine(
  token: string,
  periodId: string,
  body: PayLineManualCreate
) {
  return sendHr("hr-payroll-line-create", token, (client) =>
    hrCreatePayLine({
      body,
      client,
      path: { period_id: periodId },
      validator: { response: hrCreatePayLineStatus201Schema },
    }).unwrap()
  );
}

export function removePayLine(token: string, periodId: string, lineId: string) {
  return sendHr("hr-payroll-line-delete", token, async (client) => {
    await hrDeletePayLine({
      client,
      path: { line_id: lineId, period_id: periodId },
    }).unwrap();
  });
}

const PERIOD_CHANGES = {
  approve: (client: ClientInstance, periodId: string, version: string) =>
    hrApprovePayPeriod({
      body: { workflow_instance_id: version },
      client,
      path: { period_id: periodId },
      validator: { response: hrApprovePayPeriodStatus200Schema },
    }).unwrap(),
  close: (client: ClientInstance, periodId: string) =>
    hrClosePayPeriod({
      client,
      path: { period_id: periodId },
      validator: { response: hrClosePayPeriodStatus200Schema },
    }).unwrap(),
  compute: (client: ClientInstance, periodId: string) =>
    hrComputePayPeriod({
      client,
      path: { period_id: periodId },
      validator: { response: hrComputePayPeriodStatus200Schema },
    }).unwrap(),
  issue: (client: ClientInstance, periodId: string) =>
    hrApprovePayPeriodForIssue({
      client,
      path: { period_id: periodId },
      validator: { response: hrApprovePayPeriodForIssueStatus200Schema },
    }).unwrap(),
  refresh: (client: ClientInstance, periodId: string) =>
    hrRefreshPayPeriodTableState({
      client,
      path: { period_id: periodId },
      validator: { response: hrRefreshPayPeriodTableStateStatus200Schema },
    }).unwrap(),
  submit: (client: ClientInstance, periodId: string, version: string) =>
    hrSubmitPayPeriod({
      body: { warning_version: version || null },
      client,
      path: { period_id: periodId },
      validator: { response: hrSubmitPayPeriodStatus200Schema },
    }).unwrap(),
};
export type PeriodChange = keyof typeof PERIOD_CHANGES;

export function isPeriodChange(value: string): value is PeriodChange {
  return Object.hasOwn(PERIOD_CHANGES, value);
}

export function changePayPeriod(
  token: string,
  periodId: string,
  change: PeriodChange,
  version = ""
) {
  return sendHr(
    `hr-payroll-${change}`,
    token,
    (client) => PERIOD_CHANGES[change](client, periodId, version),
    LONG_MS
  );
}

export function returnPayPeriod(
  token: string,
  periodId: string,
  comments: string,
  workflowInstanceId: string
) {
  return sendHr("hr-payroll-return", token, (client) =>
    hrReturnPayPeriod({
      body: { comments, workflow_instance_id: workflowInstanceId },
      client,
      path: { period_id: periodId },
      validator: { response: hrReturnPayPeriodStatus200Schema },
    }).unwrap()
  );
}

const FILES = {
  bank: hrExportBankTransferCsv,
  hours: hrExportPayPeriodCsv,
  journal: hrExportGlJournalCsv,
};

/**
 * One pay file as text, or why there is none. The API records who made it, so it is
 * asked for once, never again by itself.
 */
export async function makePayFile(
  token: string,
  periodId: string,
  file: PayFile
): Promise<{ content: string } | { reason: PayFileReason }> {
  try {
    const client = await requestApiClient(getAuthConfig(), {
      accessToken: token,
      timeoutMs: LONG_MS,
    });
    const content = await FILES[file]({
      client,
      path: { period_id: periodId },
    }).unwrap();
    return { content: String(content) };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.code === "step_up_required") {
        return { reason: "confirm" };
      }
      if (error.status === 403 && NEEDS_TWO_STEP.test(error.detail)) {
        return { reason: "sign-in" };
      }
      if ([403, 404, 409].includes(error.status)) {
        return { reason: "refused" };
      }
    }
    reportError(error, `hr-payroll-file-${file}`);
    return { reason: "unavailable" };
  }
}
