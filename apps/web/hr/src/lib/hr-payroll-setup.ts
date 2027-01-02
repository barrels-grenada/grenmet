import "server-only";

import type {
  DeductionTypeCreate,
  EmployeeBasicPayCreate,
  EmployeeDeductionCreate,
  EmployeePayProfilePublic,
  EmployeePayProfileUpdate,
  PayItemRateCreate,
  PayrollExportSettingsUpdate,
  SocialInsuranceSchemeCreate,
  TableStateUpdate,
  TaxTableCreate,
} from "@barrelsgd/api-client";
import {
  hrCreateDeductionType,
  hrCreateDeductionTypeStatus201Schema,
  hrCreateEmployeeBasicPay,
  hrCreateEmployeeBasicPayStatus201Schema,
  hrCreateEmployeeDeduction,
  hrCreateEmployeeDeductionStatus201Schema,
  hrCreatePayItemRate,
  hrCreatePayItemRateStatus201Schema,
  hrCreateSocialInsuranceScheme,
  hrCreateSocialInsuranceSchemeStatus201Schema,
  hrCreateTaxTable,
  hrCreateTaxTableStatus201Schema,
  hrListEmployeePayProfiles,
  hrListEmployeePayProfilesStatus200Schema,
  hrListPayItems,
  hrListPayItemsStatus200Schema,
  hrListStatutoryTables,
  hrListStatutoryTablesStatus200Schema,
  hrSetStatutoryTableState,
  hrSetStatutoryTableStateStatus200Schema,
  hrUpdateEmployeePayProfile,
  hrUpdateEmployeePayProfileStatus200Schema,
  hrUpdatePayrollDepartmentSetting,
  hrUpdatePayrollDepartmentSettingStatus200Schema,
  hrUpdatePayrollExportSettings,
  hrUpdatePayrollExportSettingsStatus200Schema,
} from "@barrelsgd/api-client";
import { loadPayroll } from "@/lib/hr-payroll-config";
import { sendHr } from "@/lib/hr-setup-write";
import type { TableKind } from "@/lib/pay-table-words";

/** What payroll is worked out from: rates, tables, deductions, profiles, export settings. */

export function loadPayItems(token: string, organisationId: string) {
  return loadPayroll("hr-payroll-items", token, (client) =>
    hrListPayItems({
      client,
      query: { organisation_id: organisationId },
      validator: { response: hrListPayItemsStatus200Schema },
    }).unwrap()
  );
}

/** The most the API gives at once. */
const PROFILES_AT_ONCE = 500;

/** Everybody's pay profile, so that a search never misses somebody further down the list. */
export function loadPayProfiles(token: string, organisationId: string) {
  return loadPayroll("hr-payroll-profiles", token, async (client) => {
    const read = (skip: number) =>
      hrListEmployeePayProfiles({
        client,
        query: {
          limit: PROFILES_AT_ONCE,
          organisation_id: organisationId,
          skip,
        },
        validator: { response: hrListEmployeePayProfilesStatus200Schema },
      }).unwrap();
    const start = await read(0);
    const skips = Array.from(
      { length: Math.ceil(start.count / PROFILES_AT_ONCE) - 1 },
      (_, index) => (index + 1) * PROFILES_AT_ONCE
    );
    const rest = await Promise.all(skips.map(read));
    const people: EmployeePayProfilePublic[] = [start, ...rest].flatMap(
      (part) => part.data
    );
    return {
      people,
      reasonVisible: start.calendar_override_reason_visible,
    };
  });
}

export function recordBasicPay(token: string, body: EmployeeBasicPayCreate) {
  return sendHr("hr-payroll-basic-pay", token, (client) =>
    hrCreateEmployeeBasicPay({
      body,
      client,
      validator: { response: hrCreateEmployeeBasicPayStatus201Schema },
    }).unwrap()
  );
}

export function addItemRate(token: string, body: PayItemRateCreate) {
  return sendHr("hr-payroll-item-rate", token, (client) =>
    hrCreatePayItemRate({
      body,
      client,
      validator: { response: hrCreatePayItemRateStatus201Schema },
    }).unwrap()
  );
}

export function addTaxTable(token: string, body: TaxTableCreate) {
  return sendHr("hr-payroll-tax-table", token, (client) =>
    hrCreateTaxTable({
      body,
      client,
      validator: { response: hrCreateTaxTableStatus201Schema },
    }).unwrap()
  );
}

export function addScheme(token: string, body: SocialInsuranceSchemeCreate) {
  return sendHr("hr-payroll-scheme", token, (client) =>
    hrCreateSocialInsuranceScheme({
      body,
      client,
      validator: { response: hrCreateSocialInsuranceSchemeStatus201Schema },
    }).unwrap()
  );
}

export function addDeductionType(token: string, body: DeductionTypeCreate) {
  return sendHr("hr-payroll-deduction-type", token, (client) =>
    hrCreateDeductionType({
      body,
      client,
      validator: { response: hrCreateDeductionTypeStatus201Schema },
    }).unwrap()
  );
}

export function enrolEmployee(token: string, body: EmployeeDeductionCreate) {
  return sendHr("hr-payroll-enrolment", token, (client) =>
    hrCreateEmployeeDeduction({
      body,
      client,
      validator: { response: hrCreateEmployeeDeductionStatus201Schema },
    }).unwrap()
  );
}

export function setTableState(
  token: string,
  kind: TableKind,
  tableId: string,
  body: TableStateUpdate
) {
  return sendHr("hr-payroll-table-state", token, (client) =>
    hrSetStatutoryTableState({
      body,
      client,
      path: { kind, table_id: tableId },
      validator: { response: hrSetStatutoryTableStateStatus200Schema },
    }).unwrap()
  );
}

export function savePayProfile(
  token: string,
  userId: string,
  body: EmployeePayProfileUpdate
) {
  return sendHr("hr-payroll-profile", token, (client) =>
    hrUpdateEmployeePayProfile({
      body,
      client,
      path: { user_id: userId },
      validator: { response: hrUpdateEmployeePayProfileStatus200Schema },
    }).unwrap()
  );
}

export function saveDepartmentDefault(
  token: string,
  departmentId: string,
  shiftWorkers: boolean
) {
  return sendHr("hr-payroll-department-default", token, (client) =>
    hrUpdatePayrollDepartmentSetting({
      body: { shift_worker_default: shiftWorkers },
      client,
      path: { department_id: departmentId },
      validator: { response: hrUpdatePayrollDepartmentSettingStatus200Schema },
    }).unwrap()
  );
}

export function saveExportSettings(
  token: string,
  body: PayrollExportSettingsUpdate
) {
  return sendHr("hr-payroll-export-settings", token, (client) =>
    hrUpdatePayrollExportSettings({
      body,
      client,
      validator: { response: hrUpdatePayrollExportSettingsStatus200Schema },
    }).unwrap()
  );
}

/** The pay tables alone: what a confirmation is checked against. */
export function loadStatutoryTables(token: string, organisationId: string) {
  return loadPayroll("hr-payroll-tables", token, (client) =>
    hrListStatutoryTables({
      client,
      query: { organisation_id: organisationId },
      validator: { response: hrListStatutoryTablesStatus200Schema },
    }).unwrap()
  );
}
