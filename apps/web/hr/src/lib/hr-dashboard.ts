import "server-only";
import type {
  DepartmentPublic,
  RosterCalendarEntry,
  WorkflowInboxItem,
} from "@barrelsgd/api-client";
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
import type { RosterLoad } from "@/lib/hr-roster";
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

const ROSTER_BATCH_SIZE = 6;
/** For all roster reads of a visit together: the whole page waits for them. */
const ROSTER_LIMIT_MS = 10_000;

interface DepartmentRead {
  department: string;
  load: RosterLoad<RosterCalendarEntry[]>;
}

/** Reads the rosters a few at a time. What has no answer in time is left out. */
async function readRosters(
  accessToken: string,
  departments: readonly DepartmentPublic[],
  date: string
): Promise<DepartmentRead[]> {
  const reads: DepartmentRead[] = [];
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      late = true;
      reportError(new Error("Roster reads ran out of time"), "hr-roster-limit");
      resolve();
    }, ROSTER_LIMIT_MS);
  });
  const readOne = async (department: DepartmentPublic) => {
    const load = await loadRosterWindow(accessToken, {
      departmentId: department.id,
      start: date,
      end: date,
    });
    if (!late) {
      reads.push({ department: department.name, load });
    }
  };
  const readAll = async () => {
    for (let i = 0; i < departments.length && !late; i += ROSTER_BATCH_SIZE) {
      await Promise.all(
        departments.slice(i, i + ROSTER_BATCH_SIZE).map(readOne)
      );
    }
  };
  try {
    await Promise.race([readAll(), timeUp]);
  } finally {
    clearTimeout(timer);
  }
  return reads;
}

export interface RosterCover {
  date: string;
  /** Successful reads, including departments with no shifts. */
  departmentsRead: number;
  departmentsTotal: number;
  /** Failed, refused or too late, excluding departments beyond the limit. */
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
  const selected = departments.value.slice(0, MAX_DEPARTMENTS);
  const reads = await readRosters(accessToken, selected, date);
  const granted = reads.flatMap(({ department, load }) =>
    load.ok ? [{ department, entries: load.value }] : []
  );
  if (granted.length === 0 && selected.length > 0) {
    return { ok: false, reason: "unavailable" };
  }
  return {
    ok: true,
    value: {
      date,
      departmentsRead: granted.length,
      departmentsTotal: departments.value.length,
      failed: selected.length - granted.length,
      rows: coverToday(granted),
    },
  };
}
