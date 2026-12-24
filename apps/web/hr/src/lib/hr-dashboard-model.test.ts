import type {
  DepartmentPublic,
  PayPeriodPublic,
  RosterCalendarEntry,
  WorkflowInboxItem,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  coverToday,
  leaveWaiting,
  payrollSummary,
  waitingWords,
} from "@/lib/hr-dashboard-model";

const NOW = new Date("2026-12-19T15:00:00Z");
const DEPARTMENTS = [
  { id: "d-1", name: "Operations", code: "OPS", organisation_id: "o-1" },
  { id: "d-2", name: "Fire", code: "FIR", organisation_id: "o-1" },
] as DepartmentPublic[];

function inbox(over: Partial<WorkflowInboxItem>): WorkflowInboxItem {
  return {
    instance_id: "i-1",
    workflow_type: "LEAVE_REQUEST",
    entity_type: "leave_request",
    entity_id: "e-1",
    department_id: "d-1",
    requested_by_user_id: "u-1",
    requester_name: "Test Person",
    submitted_at: "2026-12-16T15:00:00Z",
    current_step_order: 1,
    step_is_named: false,
    ...over,
  } as WorkflowInboxItem;
}

describe("leaveWaiting", () => {
  it("keeps only leave requests from the organisation's departments, oldest first", () => {
    const summary = leaveWaiting(
      [
        inbox({ instance_id: "new", submitted_at: "2026-12-18T15:00:00Z" }),
        inbox({ instance_id: "old", department_id: "d-2" }),
        inbox({ instance_id: "foreign", department_id: "d-other" }),
        inbox({ instance_id: "swap", workflow_type: "SHIFT_SWAP" }),
      ],
      DEPARTMENTS,
      NOW
    );
    expect(summary.items.map((i) => i.instanceId)).toEqual(["old", "new"]);
    expect(summary.items[0]).toMatchObject({
      department: "Fire",
      waitingDays: 3,
      who: "Test Person",
    });
    expect(summary.oldestDays).toBe(3);
    expect(summary.elsewhere).toBe(1);
  });

  it("only counts requests when no department can be placed", () => {
    const summary = leaveWaiting([inbox({}), inbox({})], [], NOW);
    expect(summary.items).toEqual([]);
    expect(summary.elsewhere).toBe(2);
  });

  it("copes with no date and no name", () => {
    const summary = leaveWaiting(
      [inbox({ submitted_at: null, requester_name: null })],
      DEPARTMENTS,
      NOW
    );
    expect(summary.items[0]).toMatchObject({
      waitingDays: null,
      who: "A colleague",
    });
    expect(summary.oldestDays).toBeNull();
  });
});

describe("waitingWords", () => {
  it.each([
    [null, "date not recorded"],
    [0, "since today"],
    [1, "1 day"],
    [4, "4 days"],
  ])("%s -> %s", (days, words) => {
    expect(waitingWords(days)).toBe(words);
  });
});

function period(status: PayPeriodPublic["status"]): PayPeriodPublic {
  return {
    status,
    calendar_name: "Monthly",
    start_date: "2026-12-01",
    end_date: "2026-12-31",
  } as PayPeriodPublic;
}

describe("payrollSummary", () => {
  it("marks earlier steps done and the status current", () => {
    const summary = payrollSummary([period("IN_REVIEW")]);
    expect(summary?.steps.map((s) => s.state)).toEqual([
      "done",
      "current",
      "upcoming",
      "upcoming",
      "upcoming",
    ]);
    expect(summary?.endDate).toBe("2026-12-31");
  });

  it("prefers the newest period that is not closed", () => {
    const summary = payrollSummary([period("CLOSED"), period("OPEN")]);
    expect(summary?.steps[0]?.state).toBe("current");
  });

  it("shows every step done for a closed period and null for none", () => {
    expect(
      payrollSummary([period("CLOSED")])?.steps.every((s) => s.state === "done")
    ).toBe(true);
    expect(payrollSummary([])).toBeNull();
  });
});

function entry(over: Partial<RosterCalendarEntry>): RosterCalendarEntry {
  return {
    user_id: "u",
    display_name: "X",
    assignment_date: "2026-12-19",
    shift_code: "E",
    label: "Evening",
    category: "WORK",
    all_day: false,
    starts_at_local: "2026-12-19T14:00:00",
    ends_at_local: "2026-12-19T22:00:00",
    is_draft: false,
    availability: "SCHEDULED",
    ...over,
  } as RosterCalendarEntry;
}

describe("coverToday", () => {
  it("counts rostered and away per shift, shortest cover first, working shifts only", () => {
    const rows = coverToday([
      {
        department: "Operations",
        entries: [
          entry({}),
          entry({ availability: "LEAVE" }),
          entry({ category: "OFF", shift_code: "OFF" }),
        ],
      },
      { department: "Fire", entries: [entry({})] },
    ]);
    expect(rows).toEqual([
      {
        department: "Operations",
        shift: "Evening 14:00 to 22:00",
        rostered: 2,
        away: 1,
      },
      {
        department: "Fire",
        shift: "Evening 14:00 to 22:00",
        rostered: 1,
        away: 0,
      },
    ]);
  });

  it("counts a published shift once beside a draft of the same shift", () => {
    const rows = coverToday([
      {
        department: "Operations",
        entries: [entry({}), entry({ is_draft: true, availability: "LEAVE" })],
      },
    ]);
    expect(rows).toMatchObject([{ rostered: 1, away: 0 }]);
  });
});
