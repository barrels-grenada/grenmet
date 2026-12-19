import "server-only";
import type { WorkflowInboxItem } from "@barrelsgd/api-client";
import { hrGetInboxStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type {
  CoverRow,
  LeaveWaitingSummary,
  PayrollSummary,
} from "@/lib/hr-dashboard-model";
import {
  coverToday,
  leaveWaiting,
  MAX_DEPARTMENTS,
  payrollSummary,
} from "@/lib/hr-dashboard-model";
import { loadPayPeriods } from "@/lib/hr-payroll-periods";
import { loadRosterDepartments, loadRosterWindow } from "@/lib/hr-roster";
import { reportError } from "@/lib/report-error";
import { todayInGrenada } from "@/lib/roster-format";

/** Each dashboard section loads on its own, so one refusal leaves the others. */
export type SectionLoad<T> =
  | { ok: true; value: T }
  /** Not permitted, or nothing to show it against. Expected: the section is left out. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never drawn as an empty section. */
  | { ok: false; reason: "unavailable" };

async function loadInbox(
  accessToken: string
): Promise<SectionLoad<WorkflowInboxItem[]>> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      "/hr/workflows/instances/inbox",
      {
        parse: (payload: unknown) => hrGetInboxStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, value: list.data };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-dashboard-inbox");
    return { ok: false, reason: "unavailable" };
  }
}

export async function loadLeaveWaiting(
  accessToken: string,
  organisationId: string
): Promise<SectionLoad<LeaveWaitingSummary>> {
  const [inbox, departments] = await Promise.all([
    loadInbox(accessToken),
    loadRosterDepartments(accessToken, organisationId),
  ]);
  if (!inbox.ok) {
    return inbox;
  }
  if (!departments.ok && departments.reason === "unavailable") {
    return departments;
  }
  // The departments read needs `roster.view`. Without it requests cannot be
  // tied to this organisation, so none is named: they are only counted.
  return {
    ok: true,
    value: leaveWaiting(
      inbox.value,
      departments.ok ? departments.value : [],
      new Date()
    ),
  };
}

export async function loadPayrollSection(
  accessToken: string,
  organisationId: string
): Promise<SectionLoad<PayrollSummary | null>> {
  const load = await loadPayPeriods(accessToken, organisationId);
  if (!load.ok) {
    return load;
  }
  return { ok: true, value: payrollSummary(load.periods) };
}

export interface RosterCover {
  date: string;
  /** Departments in the organisation the person may see; only `MAX_DEPARTMENTS` are read. */
  departmentsTotal: number;
  /** Departments whose roster could not be read. */
  failed: number;
  rows: CoverRow[];
}

export async function loadRosterCover(
  accessToken: string,
  organisationId: string
): Promise<SectionLoad<RosterCover>> {
  const departments = await loadRosterDepartments(accessToken, organisationId);
  if (!departments.ok) {
    return departments;
  }
  const date = todayInGrenada();
  const reads = await Promise.all(
    departments.value.slice(0, MAX_DEPARTMENTS).map(async (department) => ({
      department: department.name,
      load: await loadRosterWindow(accessToken, {
        departmentId: department.id,
        start: date,
        end: date,
      }),
    }))
  );
  const granted = reads.flatMap(({ department, load }) =>
    load.ok ? [{ department, entries: load.value }] : []
  );
  const unreadable = reads.filter(
    ({ load }) => !load.ok && load.reason === "unavailable"
  ).length;
  if (granted.length === 0 && reads.length > 0) {
    return unreadable > 0
      ? { ok: false, reason: "unavailable" }
      : { ok: false, reason: "not-granted" };
  }
  return {
    ok: true,
    value: {
      date,
      departmentsTotal: departments.value.length,
      failed: unreadable,
      rows: coverToday(granted),
    },
  };
}
