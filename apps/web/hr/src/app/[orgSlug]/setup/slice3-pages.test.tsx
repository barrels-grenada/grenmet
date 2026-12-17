import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";
import {
  loadDepartmentRuleSet,
  loadOrganisationRuleSet,
} from "@/lib/hr-setup-roster-rules";
import { loadOrganisationStaff } from "@/lib/hr-staff";
import BaselinePersonPage from "./baseline/[userId]/page";
import BaselinePage from "./baseline/page";
import NotificationPage from "./notifications/[eventKey]/page";
import NotificationsPage from "./notifications/page";
import DepartmentRulesPage from "./roster-rules/[departmentId]/page";
import RosterRulesPage from "./roster-rules/page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({ loadOrganisationStaff: vi.fn() }));
vi.mock("@/lib/hr-setup-notifications", () => ({
  loadNotificationSettings: vi.fn(),
}));
vi.mock("@/lib/hr-setup-roster-rules", () => ({
  loadDepartmentRuleSet: vi.fn(),
  loadOrganisationRuleSet: vi.fn(),
}));
vi.mock("./baseline/actions", () => ({
  saveBalanceAction: vi.fn(),
  saveServiceAction: vi.fn(),
}));
vi.mock("./notifications/actions", () => ({ saveNotificationAction: vi.fn() }));
vi.mock("./roster-rules/actions", () => ({
  clearDepartmentRulesAction: vi.fn(),
  saveRuleSetAction: vi.fn(),
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const DEPARTMENT = {
  id: "ops",
  organisation_id: GAA.id,
  code: "ops",
  name: "Operations",
};
const RULES = {
  organisation_id: GAA.id,
  department_id: null,
  source: "ORGANISATION" as const,
  work_pattern: "ROTATION" as const,
  worker_type: "SHIFT" as const,
  max_consecutive_shifts: 6,
  min_days_off_after_run: null,
  shift_daily_hours: "8.00",
  shift_weekly_hours: null,
  non_shift_daily_hours: null,
  non_shift_weekly_hours: null,
  weekend_window_weeks: null,
  notice_days: null,
  overtime_bands_enabled: true,
  weekday_first_hours: "4.00",
  weekday_first_rate: "1.50",
  weekday_after_rate: "2.00",
  saturday_window_start: "06:00",
  saturday_window_end: "12:00",
  saturday_window_rate: "1.50",
  saturday_after_rate: "2.00",
  rest_day_first_hours: "8.00",
  rest_day_first_rate: "2.00",
  rest_day_after_rate: "3.00",
  after_midnight_rate: "1.50",
  updated_by_user_id: null,
  updated_at: null,
};
const SETTING = {
  event_key: "leave.pending",
  label: "Leave waiting",
  description: "A leave request is waiting.",
  audience: "Approvers",
  variables: ["name"],
  email_mutable: true,
  enabled: true,
  email_enabled: true,
  recipient_roles: ["HR_ADMIN"],
  default_roles: [],
  title_template: "Leave waiting",
  body_template: "Please look.",
  default_title_template: "Leave waiting",
  default_body_template: "Please look.",
  params: { remind_after_days: 2 },
  customised: false,
  snoozable: true,
};
const PERSON = {
  user_id: "u-1",
  email: "a@example.com",
  name: "Ada Quinn",
  number: "1",
  department_id: "ops",
  grade_id: "g-1",
  mailbox_ready: true,
  email_verified: true,
  employment_ready: true,
  status: "ACTIVE",
  account_active: true,
  staff_approval_ready: true,
  registration_pending: false,
  employee_number: "E1",
  start_date: "2020-01-15",
  probation_end_date: null,
};

const STAFF_ADMINS_ONLY = /Staff are set up by HR administrators/u;
const ADMINS_ONLY = /set up by HR administrators/u;
const COULD_NOT_LOAD = /We could not load/u;
const NO_ACCESS = /No access to this organisation/u;
const NOT_DEPARTMENT = /department is not in this organisation/u;
const NOT_NOTIFICATION = /notification is not in this organisation/u;
const NOT_PERSON = /person is not in this organisation/u;

function p<T extends object>(value: T) {
  return { params: Promise.resolve(value) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadSetupDepartments).mockResolvedValue({
    ok: true,
    departments: [DEPARTMENT],
  });
  vi.mocked(loadOrganisationRuleSet).mockResolvedValue({
    ok: true,
    rules: RULES,
  });
  vi.mocked(loadDepartmentRuleSet).mockResolvedValue({
    ok: true,
    rules: { ...RULES, department_id: "ops", source: "DEPARTMENT" },
  });
  vi.mocked(loadNotificationSettings).mockResolvedValue({
    ok: true,
    settings: [SETTING],
  });
  vi.mocked(loadOrganisationStaff).mockResolvedValue({
    ok: true,
    staff: [PERSON as never],
  });
});

describe("roster rules", () => {
  it("shows the organisation form with decimals tidied and a link per department", async () => {
    render(await RosterRulesPage(p({ orgSlug: "gaa" })));
    expect(
      screen.getByRole("button", { name: "Save organisation rules" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Shift workers: hours a day")).toHaveValue(
      "8"
    );
    expect(screen.getByLabelText("Most shifts in a row")).toHaveValue("6");
    expect(screen.getByRole("link", { name: "Operations" })).toHaveAttribute(
      "href",
      "/gaa/setup/roster-rules/ops"
    );
  });
  it("forbidden says administrators only; a failure says could not load", async () => {
    vi.mocked(loadOrganisationRuleSet).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    const { unmount } = render(await RosterRulesPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(ADMINS_ONLY)).toBeInTheDocument();
    unmount();
    vi.mocked(loadOrganisationRuleSet).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RosterRulesPage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    expect(
      screen.queryByRole("button", { name: "Save organisation rules" })
    ).not.toBeInTheDocument();
  });
  it("gives a foreign slug the no-access page and reads nothing", async () => {
    render(await RosterRulesPage(p({ orgSlug: "other" })));
    expect(screen.getByText(NO_ACCESS)).toBeInTheDocument();
    expect(loadOrganisationRuleSet).not.toHaveBeenCalled();
  });
  it("opens a department's rules only if it is the organisation's own", async () => {
    render(
      await DepartmentRulesPage(p({ departmentId: "ops", orgSlug: "gaa" }))
    );
    expect(
      screen.getByRole("button", { name: "Save department rules" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Use the organisation rules" })
    ).toBeEnabled();
    vi.mocked(loadDepartmentRuleSet).mockClear();
    render(
      await DepartmentRulesPage(p({ departmentId: "foreign", orgSlug: "gaa" }))
    );
    expect(screen.getByText(NOT_DEPARTMENT)).toBeInTheDocument();
    expect(loadDepartmentRuleSet).not.toHaveBeenCalled();
  });
  it("answers 404 for a malformed department id", async () => {
    await expect(
      DepartmentRulesPage(p({ departmentId: "%E0%A4%A", orgSlug: "gaa" }))
    ).rejects.toThrow();
  });
});

describe("notifications", () => {
  it("lists events and edits one with only the timings it has", async () => {
    render(await NotificationsPage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("link", { name: "Leave waiting" })).toHaveAttribute(
      "href",
      "/gaa/setup/notifications/leave.pending"
    );
    render(
      await NotificationPage(p({ eventKey: "leave.pending", orgSlug: "gaa" }))
    );
    expect(
      screen.getByLabelText("Remind the approver after (days)")
    ).toHaveValue("2");
    expect(
      screen.queryByLabelText("Escalate after (days)")
    ).not.toBeInTheDocument();
  });
  it("forbidden, failed, foreign slug and foreign event are each plain", async () => {
    vi.mocked(loadNotificationSettings).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    const first = render(await NotificationsPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(ADMINS_ONLY)).toBeInTheDocument();
    first.unmount();
    vi.mocked(loadNotificationSettings).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const second = render(await NotificationsPage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    second.unmount();
    vi.mocked(loadNotificationSettings).mockClear();
    render(await NotificationsPage(p({ orgSlug: "other" })));
    expect(screen.getByText(NO_ACCESS)).toBeInTheDocument();
    expect(loadNotificationSettings).not.toHaveBeenCalled();
  });
  it("says a foreign event key is not in the organisation", async () => {
    vi.mocked(loadNotificationSettings).mockResolvedValue({
      ok: true,
      settings: [SETTING],
    });
    render(await NotificationPage(p({ eventKey: "nope", orgSlug: "gaa" })));
    expect(screen.getByText(NOT_NOTIFICATION)).toBeInTheDocument();
  });
});

describe("staff baseline", () => {
  it("lists people and opens only one from the organisation's own list", async () => {
    render(await BaselinePage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("link", { name: "Ada Quinn" })).toHaveAttribute(
      "href",
      "/gaa/setup/baseline/u-1"
    );
    render(await BaselinePersonPage(p({ orgSlug: "gaa", userId: "u-1" })));
    expect(
      screen.getByRole("button", { name: "Save service details" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Record balance" })
    ).toBeInTheDocument();
    render(await BaselinePersonPage(p({ orgSlug: "gaa", userId: "u-9" })));
    expect(screen.getByText(NOT_PERSON)).toBeInTheDocument();
  });
  it("forbidden, failed and foreign slug are each plain, never an empty list", async () => {
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    const first = render(await BaselinePage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(STAFF_ADMINS_ONLY)).toBeInTheDocument();
    first.unmount();
    vi.mocked(loadOrganisationStaff).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const second = render(await BaselinePage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    expect(screen.queryByText("No staff records yet.")).not.toBeInTheDocument();
    second.unmount();
    vi.mocked(loadOrganisationStaff).mockClear();
    render(await BaselinePage(p({ orgSlug: "other" })));
    expect(screen.getByText(NO_ACCESS)).toBeInTheDocument();
    expect(loadOrganisationStaff).not.toHaveBeenCalled();
  });
});
