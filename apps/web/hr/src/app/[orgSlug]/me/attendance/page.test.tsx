import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyWeek } from "@/lib/hr-attendance";
import AttendancePage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "me",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(async () => ({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "SELF", slug: "gaa" }],
  })),
}));
vi.mock("@/lib/hr-attendance", () => ({ loadMyWeek: vi.fn() }));
vi.mock("./actions", () => ({
  correctAttendanceAction: vi.fn(),
  recordAttendanceAction: vi.fn(),
}));

const SHIFT = {
  department_id: "gms",
  employee_name: "Ada",
  roster_assignment_id: "ra-1",
  scheduled_end: "2026-12-31T10:00:00Z",
  scheduled_start: "2026-12-31T02:30:00Z",
  shift_code: "N",
  shift_date: "2026-12-30",
  user_id: "me",
};
const SENT = {
  arrived_at: "2026-12-31T02:30:00Z",
  attendance_id: "att-1",
  departed_at: "2026-12-31T10:00:00Z",
  review_status: "PENDING",
  roster_assignment_id: "ra-2",
};
const PLANNED = /Planned 30 December at 22:30 to 31 December at 06:00/u;
const ARRIVED = "I arrived now";
const NO_SHIFTS = /no published shifts this week/u;
const FAILED = /could not load your shifts/u;

const open = async (day?: string) =>
  render(
    await AttendancePage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({ day }),
    })
  );

function week(...shifts: object[]) {
  vi.mocked(loadMyWeek).mockResolvedValue({
    ok: true,
    value: {
      approved_hours: "0",
      period_end: "2027-01-02",
      period_start: "2026-12-27",
      recorded_hours: "7.50",
      shifts,
    } as never,
  });
}

beforeEach(() => vi.clearAllMocks());

it("offers times for an open shift and only a correction for one that was sent", async () => {
  week(SHIFT, { ...SHIFT, ...SENT });
  await open("2026-12-30");
  expect(loadMyWeek).toHaveBeenCalledWith("tok-1", "2026-12-30");
  const list = screen.getByRole("list", { name: "Shifts" });
  const [first, second] = Array.from(list.children) as HTMLElement[];
  expect(first).toHaveTextContent(PLANNED);
  expect(
    within(first as HTMLElement).getByRole("button", { name: ARRIVED })
  ).toBeVisible();
  expect(second).toHaveTextContent("Waiting for approval");
  expect(
    within(second as HTMLElement).queryByRole("button", { name: ARRIVED })
  ).toBeNull();
  expect(second).toHaveTextContent("The times are wrong");
  expect(
    screen.getByRole("link", { name: "Download this week (PDF)" })
  ).toHaveAttribute("href", "/gaa/me/attendance/week/2026-12-30/pdf");
});

it("reads this week for a day that does not exist", async () => {
  vi.useFakeTimers({ now: new Date("2027-01-01T02:00:00Z"), toFake: ["Date"] });
  week();
  await open("2026-02-31");
  expect(loadMyWeek).toHaveBeenCalledWith("tok-1", "2026-12-31");
  expect(screen.getByText(NO_SHIFTS)).toBeVisible();
  vi.useRealTimers();
});

it("never shows a failed read as an empty week", async () => {
  vi.mocked(loadMyWeek).mockResolvedValue({ ok: false, reason: "unavailable" });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent(FAILED);
  expect(screen.queryByText(NO_SHIFTS)).toBeNull();
});
