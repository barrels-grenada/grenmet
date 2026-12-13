import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import {
  loadMyRoster,
  loadRosterDepartments,
  loadRosterPeriods,
  loadRosterWindow,
} from "@/lib/hr-roster";
import { loadAssignableShifts, loadRosterPeople } from "@/lib/hr-roster-edit";
import RosterPage from "./page";

vi.mock("./actions", () => ({
  movePeriodAction: vi.fn(),
  saveAssignmentsAction: vi.fn(),
}));
vi.mock("@/lib/hr-roster-edit", () => ({
  loadAssignableShifts: vi.fn(),
  loadRosterPeople: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-roster", () => ({
  loadMyRoster: vi.fn(),
  loadRosterDepartments: vi.fn(),
  loadRosterPeriods: vi.fn(),
  loadRosterWindow: vi.fn(),
}));

const GRID_NAME = /Operations roster, 1 December 2026 to 14 December 2026/u;
const LEAVE_WORD = /Leave/u;
const SECOND_PERIOD = /15 Dec/u;
const NO_DEPT_ROSTER = /does not include the department roster/u;
const NO_DEPTS = /No departments are in your roster scope/u;

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "DEPARTMENT" as const,
};

const OPS = {
  id: "dept-1",
  organisation_id: GAA.id,
  code: "OPS",
  name: "Operations",
};
const FIRE = {
  id: "dept-2",
  organisation_id: GAA.id,
  code: "FIRE",
  name: "Fire service",
};

function period(overrides: Record<string, unknown>) {
  return {
    id: "p-1",
    department_id: "dept-1",
    period_start: "2026-12-01",
    period_end: "2026-12-14",
    status: "PUBLISHED",
    created_by_user_id: "u-1",
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
    ...overrides,
  } as never;
}

function periodsLoad(periods: unknown[], callerActions: string[] = []) {
  return {
    ok: true as const,
    value: { callerActions, periods: periods as never[] },
  };
}

function entry(overrides: Record<string, unknown>) {
  return {
    user_id: "user-a",
    display_name: "Alex Example",
    roster_name: null,
    assignment_date: "2026-12-01",
    shift_code: "D",
    label: "Day",
    category: "WORK",
    starts_at_local: "2026-12-01T07:00:00",
    ends_at_local: "2026-12-01T15:00:00",
    all_day: false,
    is_draft: false,
    availability: "SCHEDULED",
    ...overrides,
  };
}

function props(
  orgSlug: string,
  searchParams: { department?: string; period?: string } = {}
) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve(searchParams),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyRoster).mockReset();
  vi.mocked(loadRosterDepartments).mockReset();
  vi.mocked(loadRosterPeriods).mockReset();
  vi.mocked(loadRosterWindow).mockReset();
  vi.mocked(loadAssignableShifts).mockReset();
  vi.mocked(loadRosterPeople).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadRosterDepartments).mockResolvedValue({
    ok: true,
    value: [OPS, FIRE],
  });
  vi.mocked(loadRosterPeriods).mockResolvedValue(
    periodsLoad([
      period({
        id: "p-2",
        period_start: "2026-12-15",
        period_end: "2026-12-28",
      }),
      period({}),
    ])
  );
  vi.mocked(loadRosterWindow).mockResolvedValue({
    ok: true,
    value: [
      entry({}),
      entry({ assignment_date: "2026-12-02", shift_code: "OFF", label: "Off" }),
      entry({
        user_id: "user-b",
        display_name: "Blake Sample",
        roster_name: "B. Sample",
        availability: "LEAVE",
      }),
    ] as never,
  });
  vi.mocked(loadMyRoster).mockResolvedValue({ ok: true, value: [] });
  vi.mocked(loadAssignableShifts)
    .mockReset()
    .mockResolvedValue({ ok: false, reason: "not-granted" });
  vi.mocked(loadRosterPeople).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("roster (/<orgSlug>/roster)", () => {
  it("shows the period holding today as a person-by-day grid", async () => {
    render(await RosterPage(props("gaa")));
    expect(loadRosterDepartments).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(loadRosterPeriods).toHaveBeenCalledWith("tok-1", "dept-1");
    expect(loadRosterWindow).toHaveBeenCalledWith("tok-1", {
      departmentId: "dept-1",
      start: "2026-12-01",
      end: "2026-12-14",
    });
    const grid = screen.getByRole("table", {
      name: GRID_NAME,
    });
    const rows = within(grid).getAllByRole("row");
    // heading row plus two people
    expect(rows).toHaveLength(3);
    expect(within(grid).getByText("Alex Example")).toBeInTheDocument();
    // the roster name wins over the full name when there is one
    expect(within(grid).getByText("B. Sample")).toBeInTheDocument();
    expect(within(grid).getAllByText("D").length).toBeGreaterThan(0);
    expect(screen.getByText(LEAVE_WORD)).toBeInTheDocument();
  });

  it("explains each shift code in a legend with its hours", async () => {
    render(await RosterPage(props("gaa")));
    const legend = screen.getByRole("list", { name: "Shift codes" });
    expect(legend).toHaveTextContent("D");
    expect(legend).toHaveTextContent("Day");
    expect(legend).toHaveTextContent("07:00 to 15:00");
  });

  it("links departments and periods as plain links that work without scripts", async () => {
    render(await RosterPage(props("gaa")));
    const departments = screen.getByRole("navigation", {
      name: "Departments",
    });
    expect(
      within(departments).getByRole("link", { name: "Fire service" })
    ).toHaveAttribute("href", "/gaa/roster?department=dept-2");
    const periods = screen.getByRole("navigation", { name: "Roster periods" });
    expect(
      within(periods).getByRole("link", { name: SECOND_PERIOD })
    ).toHaveAttribute("href", "/gaa/roster?department=dept-1&period=p-2");
  });

  it("honours a requested department and period that are in the lists", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad([
        period({
          id: "p-9",
          department_id: "dept-2",
          period_start: "2026-12-15",
          period_end: "2026-12-28",
        }),
      ])
    );
    render(
      await RosterPage(props("gaa", { department: "dept-2", period: "p-9" }))
    );
    expect(loadRosterPeriods).toHaveBeenCalledWith("tok-1", "dept-2");
    expect(loadRosterWindow).toHaveBeenCalledWith("tok-1", {
      departmentId: "dept-2",
      start: "2026-12-15",
      end: "2026-12-28",
    });
  });

  it("ignores a department that is not in the person's list", async () => {
    render(await RosterPage(props("gaa", { department: "someone-elses" })));
    expect(loadRosterPeriods).toHaveBeenCalledWith("tok-1", "dept-1");
  });

  it("marks a draft period in words", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad([period({ status: "DRAFT" })])
    );
    render(await RosterPage(props("gaa")));
    expect(
      within(
        screen.getByRole("navigation", { name: "Roster periods" })
      ).getByText("Draft")
    ).toBeInTheDocument();
  });

  it("says plainly when the period has no shifts", async () => {
    vi.mocked(loadRosterWindow).mockResolvedValue({ ok: true, value: [] });
    render(await RosterPage(props("gaa")));
    expect(
      screen.getByText("No shifts in this period yet.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says plainly when the department has no periods", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(periodsLoad([]));
    render(await RosterPage(props("gaa")));
    expect(screen.getByText("No roster periods yet.")).toBeInTheDocument();
    expect(loadRosterWindow).not.toHaveBeenCalled();
  });

  it("shows an alert, not an empty roster, when the period read fails", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RosterPage(props("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the roster periods"
    );
    expect(
      screen.queryByText("No roster periods yet.")
    ).not.toBeInTheDocument();
  });

  it("shows an alert, not an empty roster, when the shift read fails", async () => {
    vi.mocked(loadRosterWindow).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RosterPage(props("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load this roster"
    );
    expect(
      screen.queryByText("No shifts in this period yet.")
    ).not.toBeInTheDocument();
  });

  it("shows an alert when the department list cannot be read, with no own-shift fallback", async () => {
    vi.mocked(loadRosterDepartments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RosterPage(props("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the roster"
    );
    expect(loadMyRoster).not.toHaveBeenCalled();
  });

  it("falls back to the person's own shifts when roster viewing is not granted", async () => {
    vi.mocked(loadRosterDepartments).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    vi.mocked(loadMyRoster).mockResolvedValue({
      ok: true,
      value: [entry({ assignment_date: "2026-12-06" })] as never,
    });
    render(await RosterPage(props("gaa")));
    expect(loadMyRoster).toHaveBeenCalledWith("tok-1", {
      start: "2026-12-05",
      end: "2027-01-01",
    });
    expect(
      screen.getByRole("heading", { name: "My shifts" })
    ).toBeInTheDocument();
    expect(screen.getByText(NO_DEPT_ROSTER)).toBeInTheDocument();
    expect(loadRosterPeriods).not.toHaveBeenCalled();
    const list = screen.getByRole("list", { name: "My upcoming shifts" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("Day");
    expect(list).toHaveTextContent("07:00 to 15:00");
  });

  it("says when the person has no upcoming shifts, and when that read fails", async () => {
    vi.mocked(loadRosterDepartments).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    const { unmount } = render(await RosterPage(props("gaa")));
    expect(
      screen.getByText("No upcoming shifts on the roster.")
    ).toBeInTheDocument();
    unmount();
    vi.mocked(loadMyRoster).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RosterPage(props("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your shifts"
    );
  });

  it("says so when no department is in the person's scope", async () => {
    vi.mocked(loadRosterDepartments).mockResolvedValue({ ok: true, value: [] });
    render(await RosterPage(props("gaa")));
    expect(screen.getByText(NO_DEPTS)).toBeInTheDocument();
    expect(loadRosterPeriods).not.toHaveBeenCalled();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await RosterPage(props("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadRosterDepartments).not.toHaveBeenCalled();
    expect(loadMyRoster).not.toHaveBeenCalled();
  });

  it("shows no edit, publish or close controls to a viewer", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad([period({ allowed_actions: ["edit", "close"] })])
    );
    render(await RosterPage(props("gaa")));
    expect(screen.queryByText("Edit shifts")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close period" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Change this roster" })
    ).not.toBeInTheDocument();
    expect(loadAssignableShifts).not.toHaveBeenCalled();
    expect(loadRosterPeople).not.toHaveBeenCalled();
  });

  it("offers edit and publish on a draft to a manager", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad(
        [period({ status: "DRAFT", allowed_actions: ["edit", "publish"] })],
        ["edit", "publish"]
      )
    );
    vi.mocked(loadAssignableShifts).mockResolvedValue({
      ok: true,
      value: [{ code: "D", label: "Day", is_active: true }] as never,
    });
    vi.mocked(loadRosterPeople).mockResolvedValue({
      ok: true,
      value: [{ name: "Alex Example", userId: "user-a" }],
    });
    render(await RosterPage(props("gaa")));
    expect(screen.getByText("Edit shifts")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Alex Example" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Publish roster" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close period" })
    ).not.toBeInTheDocument();
  });

  it("hides Publish and Close from an editor who lacks those keys in this department (#3869)", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad(
        [period({ status: "PUBLISHED", allowed_actions: ["edit", "close"] })],
        ["edit"]
      )
    );
    vi.mocked(loadAssignableShifts).mockResolvedValue({
      ok: true,
      value: [{ code: "D", label: "Day", is_active: true }] as never,
    });
    vi.mocked(loadRosterPeople).mockResolvedValue({ ok: true, value: [] });
    render(await RosterPage(props("gaa")));
    expect(screen.getByText("Edit shifts")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close period" })
    ).not.toBeInTheDocument();
  });

  it("shows no edit form to a roster manager of another department (#3869)", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad(
        [period({ status: "DRAFT", allowed_actions: ["edit", "publish"] })],
        []
      )
    );
    // Holds roster.manage globally, so the shift list would read fine.
    vi.mocked(loadAssignableShifts).mockResolvedValue({
      ok: true,
      value: [{ code: "D", label: "Day", is_active: true }] as never,
    });
    render(await RosterPage(props("gaa")));
    expect(screen.queryByText("Edit shifts")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Publish roster" })
    ).not.toBeInTheDocument();
  });

  it("says so when the edit check fails, rather than hiding it", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue(
      periodsLoad(
        [period({ status: "DRAFT", allowed_actions: ["edit", "publish"] })],
        ["edit", "publish"]
      )
    );
    vi.mocked(loadAssignableShifts).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RosterPage(props("gaa")));
    expect(screen.getByRole("alert", { name: "" })).toHaveTextContent(
      "could not check"
    );
  });
});
