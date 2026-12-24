import type {
  DepartmentPublic,
  PayPeriodPublic,
  RosterCalendarEntry,
  WorkflowInboxItem,
} from "@barrelsgd/api-client";
import { shiftTimes } from "@/lib/roster-format";

const DAY_MS = 86_400_000;

/** One leave request waiting for the signed-in person's approval. */
export interface LeaveWaiting {
  department: string;
  instanceId: string;
  /** Whole days since it was submitted; `null` when the API gave no date. */
  waitingDays: number | null;
  who: string;
}

export interface LeaveWaitingSummary {
  /**
   * Leave requests awaiting the person that cannot be tied to this
   * organisation's departments as the person may list them (the departments
   * read needs `roster.view` and is cut to the departments they may see). Only
   * counted, never named: they may belong to another organisation.
   */
  elsewhere: number;
  items: LeaveWaiting[];
  /** Days the oldest request has waited; `null` when none has a date. */
  oldestDays: number | null;
}

/**
 * Leave requests in this organisation that await the person. The inbox is not
 * filtered by organisation, so it is narrowed to the organisation's own
 * departments here; a request from another department is never shown. Oldest first.
 */
export function leaveWaiting(
  inbox: readonly WorkflowInboxItem[],
  departments: readonly DepartmentPublic[],
  now: Date
): LeaveWaitingSummary {
  const names = new Map(departments.map((d) => [d.id, d.name]));
  const leave = inbox.filter((item) => item.workflow_type === "LEAVE_REQUEST");
  const items = leave
    .filter((item) => names.has(item.department_id))
    .map((item) => {
      const submitted = item.submitted_at
        ? Date.parse(item.submitted_at)
        : Number.NaN;
      return {
        department: names.get(item.department_id) ?? "",
        instanceId: item.instance_id,
        submittedMs: submitted,
        waitingDays: Number.isFinite(submitted)
          ? Math.max(0, Math.floor((now.getTime() - submitted) / DAY_MS))
          : null,
        who: item.requester_name?.trim() || "A colleague",
      };
    })
    .sort((a, b) => {
      const left = Number.isFinite(a.submittedMs)
        ? a.submittedMs
        : Number.POSITIVE_INFINITY;
      const right = Number.isFinite(b.submittedMs)
        ? b.submittedMs
        : Number.POSITIVE_INFINITY;
      return left - right;
    })
    .map(
      (row): LeaveWaiting => ({
        department: row.department,
        instanceId: row.instanceId,
        waitingDays: row.waitingDays,
        who: row.who,
      })
    );
  const dated = items.flatMap((i) =>
    i.waitingDays === null ? [] : [i.waitingDays]
  );
  return {
    items,
    elsewhere: leave.length - items.length,
    oldestDays: dated.length > 0 ? Math.max(...dated) : null,
  };
}

/** "today", "1 day", "3 days". */
export function waitingWords(days: number | null): string {
  if (days === null) {
    return "date not recorded";
  }
  if (days === 0) {
    return "since today";
  }
  return `${days} ${days === 1 ? "day" : "days"}`;
}

export type StepState = "done" | "current" | "upcoming";

export interface PayStep {
  name: string;
  state: StepState;
}

export interface PayrollSummary {
  calendar: string;
  /** The period's own last day: the API carries no separate deadline. */
  endDate: string;
  startDate: string;
  steps: PayStep[];
}

const PAY_STEPS: ReadonlyArray<{
  name: string;
  status: PayPeriodPublic["status"];
}> = [
  { name: "Inputs open", status: "OPEN" },
  { name: "In review", status: "IN_REVIEW" },
  { name: "Approved", status: "APPROVED" },
  { name: "Exported", status: "EXPORTED" },
  { name: "Closed", status: "CLOSED" },
];

function stepState(index: number, at: number, closed: boolean): StepState {
  if (closed || index < at) {
    return "done";
  }
  return index === at ? "current" : "upcoming";
}

/**
 * The period to draw: the newest one not yet closed (the list is newest
 * first), otherwise the newest. Steps before the period's status are done, its
 * own status is current, and a closed period shows every step done.
 */
export function payrollSummary(
  periods: readonly PayPeriodPublic[]
): PayrollSummary | null {
  const period = periods.find((p) => p.status !== "CLOSED") ?? periods[0];
  if (!period) {
    return null;
  }
  const at = PAY_STEPS.findIndex((s) => s.status === period.status);
  const closed = period.status === "CLOSED";
  return {
    calendar: period.calendar_name,
    startDate: period.start_date,
    endDate: period.end_date,
    steps: PAY_STEPS.map((step, index) => ({
      name: step.name,
      state: stepState(index, at, closed),
    })),
  };
}

export interface CoverRow {
  /** People rostered to the shift who are on leave or absent. */
  away: number;
  department: string;
  rostered: number;
  shift: string;
}

/**
 * Today's cover per department and shift: people on a working shift, and how
 * many of them are on leave or absent. The API holds no minimum headcount, so
 * "short" means rostered colleagues who cannot work today. A planned shift that
 * is not published is no cover; only roster managers receive those. Rows with
 * someone away come first.
 */
export function coverToday(
  perDepartment: ReadonlyArray<{
    department: string;
    entries: readonly RosterCalendarEntry[];
  }>
): CoverRow[] {
  const rows: CoverRow[] = [];
  for (const { department, entries } of perDepartment) {
    const shifts = new Map<string, CoverRow>();
    for (const entry of entries) {
      if (entry.is_draft || entry.category !== "WORK") {
        continue;
      }
      const key = entry.shift_code;
      const row = shifts.get(key) ?? {
        department,
        shift: `${entry.label} ${shiftTimes(entry)}`,
        rostered: 0,
        away: 0,
      };
      row.rostered += 1;
      if (entry.availability !== "SCHEDULED") {
        row.away += 1;
      }
      shifts.set(key, row);
    }
    rows.push(...shifts.values());
  }
  return rows.sort(
    (a, b) =>
      b.away - a.away ||
      a.department.localeCompare(b.department) ||
      a.shift.localeCompare(b.shift)
  );
}

/** Maximum department rosters read per dashboard visit. */
export const MAX_DEPARTMENTS = 60;

/** The API cuts its department list here without saying so. */
export const DEPARTMENT_LIST_LIMIT = 200;
