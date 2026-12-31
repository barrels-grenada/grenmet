import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadPlannedShifts } from "@/lib/hr-timesheet-write";
import NewTimesheetPage from "./page";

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
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-my-signature", () => ({
  loadMySignature: vi.fn(async () => ({ ok: true, signature: null })),
}));
vi.mock("@/lib/hr-timesheet-write", () => ({ loadPlannedShifts: vi.fn() }));
vi.mock("./actions", () => ({ sendTimesheetAction: vi.fn() }));
vi.mock("../actions", () => ({ deleteDraftAction: vi.fn() }));

const LINE = /28 December 2026, shift M, 8.5 h planned/u;
const SEND = /Sign and send/u;
const EXTRA = /^Another day/u;
const TOO_LONG = /at most 31 days/u;
const NOT_EMPLOYED = /no current employment record/u;

const open = async (query: { from?: string; to?: string } = {}) =>
  render(
    await NewTimesheetPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve(query),
    })
  );
const WEEK = { from: "2026-12-27", to: "2027-01-02" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMyEmployment).mockResolvedValue({
    employment: { department_id: "gms", department_name: "Met" } as never,
    ok: true,
  });
  vi.mocked(loadPlannedShifts).mockResolvedValue({
    ok: true,
    value: [
      { entry_date: "2026-12-28", roster_hours: "8.50", shift_code: "M" },
    ] as never,
  });
});

it("fills in the published shifts and adds other days on request", async () => {
  await open(WEEK);
  expect(loadPlannedShifts).toHaveBeenCalledWith("tok-1", WEEK.from, WEEK.to);
  expect(screen.getByRole("group", { name: LINE })).toBeVisible();
  expect(screen.getAllByRole("group", { name: EXTRA })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Add another day" }));
  expect(screen.getAllByRole("group", { name: EXTRA })).toHaveLength(2);
});

it("cannot be sent without a saved signature, and says where to save one", async () => {
  await open(WEEK);
  expect(screen.getByRole("button", { name: SEND })).toBeDisabled();
  expect(
    screen.getByRole("link", { name: "Save your signature" })
  ).toHaveAttribute("href", "/gaa/me/signature");
});

it("reads nothing for a period that is too long", async () => {
  await open({ from: "2027-01-01", to: "2027-03-01" });
  expect(screen.getByRole("alert")).toHaveTextContent(TOO_LONG);
  expect(loadPlannedShifts).not.toHaveBeenCalled();
});

it("says plainly that somebody is not employed here", async () => {
  vi.mocked(loadMyEmployment).mockResolvedValue({
    ok: false,
    reason: "not-employed",
  });
  await open(WEEK);
  expect(screen.getByText(NOT_EMPLOYED)).toBeVisible();
  expect(screen.queryByRole("button", { name: SEND })).toBeNull();
});
