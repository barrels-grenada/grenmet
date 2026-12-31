import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadHolidays } from "@/lib/hr-setup-holidays";
import { loadShiftTypes } from "@/lib/hr-setup-shifts";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import SetupGradePage from "./grades/[gradeId]/page";
import SetupGradesPage from "./grades/page";
import SetupHolidayPage from "./holidays/[holidayId]/page";
import SetupHolidaysPage from "./holidays/page";
import SetupShiftPage from "./shifts/[code]/page";
import SetupShiftsPage from "./shifts/page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-staff", () => ({ loadOrganisationGrades: vi.fn() }));
vi.mock("@/lib/hr-setup-holidays", () => ({ loadHolidays: vi.fn() }));
vi.mock("@/lib/hr-setup-shifts", () => ({ loadShiftTypes: vi.fn() }));
vi.mock("./grades/actions", () => ({ saveGradeAction: vi.fn() }));
vi.mock("./holidays/actions", () => ({
  removeHolidayAction: vi.fn(),
  saveHolidayAction: vi.fn(),
}));
vi.mock("./shifts/actions", () => ({ saveShiftAction: vi.fn() }));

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
const GRADE = {
  id: "g-1",
  department_id: "ops",
  code: "AO1",
  label: "Officer",
  rank: 2,
  is_active: true,
};
const SHIFT = {
  code: "D1",
  label: "Day",
  category: "WORK" as const,
  start_time: "06:00",
  end_time: "14:00",
  ends_next_day: false,
  break_minutes: 0,
  counts_as_work_hours: true,
  needs_reason: false,
  needs_approval: false,
  is_active: true,
};
const HOLIDAY = {
  id: "h-1",
  name: "Carnival",
  holiday_date: "2027-08-09",
  is_recurring: true,
  country_code: "GD",
  needs_verification: false,
  created_by_user_id: "u",
  created_at: "2026-12-01T00:00:00Z",
};

const ADMINS_ONLY = /set up by HR administrators/u;
const SHARED = /shared by every organisation/u;
const GLOBAL_MANAGE = /across all organisations/u;
const COULD_NOT_LOAD = /We could not load/u;

const RE_0 = /Officer \(AO1/u;
const RE_1 = /No access to this organisation/u;
const RE_2 = /not in this organisation/u;
const RE_3 = /D1 Day \(06:00 to 14:00\)/u;
const RE_4 = /^Code/u;
const RE_5 = /2027-08-09 Carnival/u;
const RE_6 = /No holidays set/u;

function p<T extends object>(value: T) {
  return { params: Promise.resolve(value), searchParams: Promise.resolve({}) };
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
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    ok: true,
    grades: [GRADE],
  });
  vi.mocked(loadShiftTypes).mockResolvedValue({ ok: true, shifts: [SHIFT] });
  vi.mocked(loadHolidays).mockResolvedValue({ ok: true, holidays: [HOLIDAY] });
});

describe("grades", () => {
  it("lists grades under their department with the add form", async () => {
    render(await SetupGradesPage(p({ orgSlug: "gaa" })));
    expect(
      screen.getByRole("heading", { name: "Operations" })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: RE_0 })).toHaveAttribute(
      "href",
      "/gaa/setup/grades/g-1"
    );
    expect(
      screen.getByRole("button", { name: "Add grade" })
    ).toBeInTheDocument();
  });
  it("shows a failed read as unavailable, never as an empty list, without the form", async () => {
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await SetupGradesPage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    expect(screen.queryByText("No grades yet.")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add grade" })
    ).not.toBeInTheDocument();
  });
  it("says administrators only when forbidden", async () => {
    vi.mocked(loadOrganisationGrades).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupGradesPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(ADMINS_ONLY)).toBeInTheDocument();
  });
  it("gives a foreign slug the no-access page and reads nothing", async () => {
    render(await SetupGradesPage(p({ orgSlug: "other" })));
    expect(screen.getByText(RE_1)).toBeInTheDocument();
    expect(loadOrganisationGrades).not.toHaveBeenCalled();
  });
  it("edits only a grade found in the organisation's list", async () => {
    render(await SetupGradePage(p({ gradeId: "g-1", orgSlug: "gaa" })));
    expect(
      screen.getByRole("button", { name: "Save grade" })
    ).toBeInTheDocument();
    render(await SetupGradePage(p({ gradeId: "g-x", orgSlug: "gaa" })));
    expect(screen.getByText(RE_2)).toBeInTheDocument();
  });
});

describe("shift types", () => {
  it("lists shift types with the add form and says the catalogue is shared", async () => {
    render(await SetupShiftsPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(SHARED)).toHaveTextContent(
      "roster.shift_types.manage"
    );
    expect(screen.getByRole("link", { name: RE_3 })).toHaveAttribute(
      "href",
      "/gaa/setup/shifts/D1"
    );
    expect(
      screen.getByRole("button", { name: "Add shift type" })
    ).toBeInTheDocument();
  });
  it("shows failure as unavailable and forbidden as administrators only", async () => {
    vi.mocked(loadShiftTypes).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const { unmount } = render(await SetupShiftsPage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    expect(screen.queryByText("No shift types yet.")).not.toBeInTheDocument();
    unmount();
    vi.mocked(loadShiftTypes).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupShiftsPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(GLOBAL_MANAGE)).toBeInTheDocument();
    expect(screen.queryByText(ADMINS_ONLY)).not.toBeInTheDocument();
  });
  it("foreign slug reads nothing; edit shows the code read-only", async () => {
    render(await SetupShiftsPage(p({ orgSlug: "other" })));
    expect(loadShiftTypes).not.toHaveBeenCalled();
    render(await SetupShiftPage(p({ code: "D1", orgSlug: "gaa" })));
    expect(screen.getByLabelText(RE_4)).toHaveAttribute("readonly");
  });
});

describe("malformed route values", () => {
  it("answers 404 for a malformed percent sequence in a grade id or shift code", async () => {
    await expect(
      SetupGradePage(p({ gradeId: "%E0%A4%A", orgSlug: "gaa" }))
    ).rejects.toThrow();
    await expect(
      SetupShiftPage(p({ code: "100%", orgSlug: "gaa" }))
    ).rejects.toThrow();
    expect(loadOrganisationGrades).not.toHaveBeenCalled();
    expect(loadShiftTypes).not.toHaveBeenCalled();
  });
  it("finds an encoded shift code", async () => {
    render(await SetupShiftPage(p({ code: "D%31", orgSlug: "gaa" })));
    expect(screen.getByLabelText(RE_4)).toHaveAttribute("readonly");
  });
  it.each(["", "0", "0000", "abc"])(
    "does not call the API for year=%j on a holiday",
    async (year) => {
      render(
        await SetupHolidayPage({
          params: Promise.resolve({ holidayId: "h-1", orgSlug: "gaa" }),
          searchParams: Promise.resolve({ year }),
        })
      );
      for (const call of vi.mocked(loadHolidays).mock.calls) {
        expect(call[1]).toBeGreaterThanOrEqual(2000);
      }
    }
  );
});

describe("holidays", () => {
  it("lists the year's holidays with the add form and says the calendar is shared", async () => {
    render(await SetupHolidaysPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(SHARED)).toHaveTextContent(
      "roster.holidays.manage"
    );
    expect(screen.getByRole("link", { name: RE_5 })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add holiday" })
    ).toBeInTheDocument();
  });
  it("shows failure as unavailable and forbidden as administrators only", async () => {
    vi.mocked(loadHolidays).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const { unmount } = render(await SetupHolidaysPage(p({ orgSlug: "gaa" })));
    expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_LOAD);
    expect(screen.queryByText(RE_6)).not.toBeInTheDocument();
    unmount();
    vi.mocked(loadHolidays).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    render(await SetupHolidaysPage(p({ orgSlug: "gaa" })));
    expect(screen.getByText(GLOBAL_MANAGE)).toBeInTheDocument();
    expect(screen.queryByText(ADMINS_ONLY)).not.toBeInTheDocument();
  });
  it("foreign slug reads nothing; edit finds the holiday by id", async () => {
    render(await SetupHolidaysPage(p({ orgSlug: "other" })));
    expect(loadHolidays).not.toHaveBeenCalled();
    render(await SetupHolidayPage(p({ holidayId: "h-1", orgSlug: "gaa" })));
    expect(
      screen.getByRole("button", { name: "Save holiday" })
    ).toBeInTheDocument();
  });
});
