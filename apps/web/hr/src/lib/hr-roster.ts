import "server-only";
import type {
  DepartmentPublic,
  RosterCalendarEntry,
  RosterPeriodPublic,
} from "@barrelsgd/api-client";
import {
  hrListAssignmentsStatus200Schema,
  hrListDepartmentsStatus200Schema,
  hrListPeriodsStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * Read-only roster reads (#3844). FastAPI decides what each person may see:
 * `roster.view` through their assignment scope (SELF widens to the own
 * department, DEPARTMENT to that department, ALL to the organisation), and
 * draft periods only for `roster.manage`. This app shows what comes back and
 * never filters by scope itself.
 */
export type RosterLoad<T> =
  | { ok: true; value: T }
  /** The API refused the read. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty roster. */
  | { ok: false; reason: "unavailable" };

async function read<T>(
  accessToken: string,
  path: string,
  parse: (payload: unknown) => T,
  source: string,
  refusals: readonly number[] = [403]
): Promise<RosterLoad<T>> {
  try {
    const value = await authApiFetch(
      getAuthConfig(),
      path,
      { parse },
      { accessToken }
    );
    return { ok: true, value };
  } catch (error) {
    if (isAuthApiError(error) && refusals.includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, source);
    return { ok: false, reason: "unavailable" };
  }
}

/** The departments of one organisation that the person may see rosters for. */
export function loadRosterDepartments(
  accessToken: string,
  organisationId: string
): Promise<RosterLoad<DepartmentPublic[]>> {
  const query = new URLSearchParams({ organisation_id: organisationId });
  return read(
    accessToken,
    `/hr/departments?${query}`,
    (payload) => hrListDepartmentsStatus200Schema.parse(payload).data,
    "hr-roster-departments",
    [403, 404]
  );
}

/**
 * Roster periods of one department, newest first (drafts only for managers),
 * with what the caller may do in that department (`callerActions`: edit,
 * publish, close; #3869). The actions only decide which controls to show;
 * FastAPI checks every write.
 */
export interface RosterPeriods {
  callerActions: string[];
  periods: RosterPeriodPublic[];
}

export function loadRosterPeriods(
  accessToken: string,
  departmentId: string
): Promise<RosterLoad<RosterPeriods>> {
  const query = new URLSearchParams({ department_id: departmentId });
  return read(
    accessToken,
    `/hr/rosters/periods?${query}`,
    (payload) => {
      const parsed = hrListPeriodsStatus200Schema.parse(payload);
      return {
        callerActions: parsed.caller_actions ?? [],
        periods: parsed.data,
      };
    },
    "hr-roster-periods"
  );
}

/** Everyone's rostered days in one department over a window (at most 92 days). */
export function loadRosterWindow(
  accessToken: string,
  window: { departmentId: string; start: string; end: string }
): Promise<RosterLoad<RosterCalendarEntry[]>> {
  const query = new URLSearchParams({
    scope: "department",
    department_id: window.departmentId,
    start: window.start,
    end: window.end,
  });
  return read(
    accessToken,
    `/hr/rosters/assignments?${query}`,
    (payload) => hrListAssignmentsStatus200Schema.parse(payload).data,
    "hr-roster-window",
    [403, 404]
  );
}

/** The caller's own rostered days (no roster permission needed). */
export function loadMyRoster(
  accessToken: string,
  window: { start: string; end: string }
): Promise<RosterLoad<RosterCalendarEntry[]>> {
  const query = new URLSearchParams({
    scope: "me",
    start: window.start,
    end: window.end,
  });
  return read(
    accessToken,
    `/hr/rosters/assignments?${query}`,
    (payload) => hrListAssignmentsStatus200Schema.parse(payload).data,
    "hr-roster-mine"
  );
}
