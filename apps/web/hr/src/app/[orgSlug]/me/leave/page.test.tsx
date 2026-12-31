import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyLeaveRequests } from "@/lib/hr-my-leave";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import MyLeavePage from "./page";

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
vi.mock("@/lib/hr-my-leave", () => ({ loadMyLeaveRequests: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

const NO_RECORD = /no current employment record in this organisation/u;

function request(overrides: Record<string, unknown>) {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    user_id: "22222222-2222-4222-8222-222222222222",
    department_id: "dept-1",
    leave_type: "VACATION",
    start_date: "2026-12-21",
    end_date: "2026-12-24",
    days_requested: "4",
    days_with_pay: "4",
    days_without_pay: "0",
    status: "SUBMITTED",
    workflow_status: "PENDING",
    ...overrides,
  };
}

function params(orgSlug: string, sent?: string) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve({ sent }),
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyLeaveRequests).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

const CHANGE = /^Change and send/u;

describe("my leave (/<orgSlug>/me/leave)", () => {
  it("lists own requests with dates, days and status in words", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: true,
      list: {
        count: 2,
        page: 1,
        size: 50,
        data: [
          request({}),
          request({
            id: "55555555-5555-4555-8555-555555555555",
            leave_type: "SICK",
            days_requested: "1",
            workflow_status: "RETURNED",
            returned_reason: "Add a date",
          }),
        ],
      } as never,
    });
    render(await MyLeavePage(params("gaa")));

    expect(loadMyLeaveRequests).toHaveBeenCalledWith("tok-1", GAA.id);
    const rows = within(
      screen.getByRole("list", { name: "Leave requests" })
    ).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Vacation");
    expect(rows[0]).toHaveTextContent("21 December 2026 to 24 December 2026");
    expect(rows[0]).toHaveTextContent("4 days");
    expect(rows[0]).toHaveTextContent("Waiting for approval");
    expect(rows[1]).toHaveTextContent("1 day");
    expect(rows[1]).toHaveTextContent("Returned to you");
    expect(rows[1]).toHaveTextContent("Reason returned: Add a date");
  });

  it("offers to change only what came back or was never sent, and says it was sent", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: true,
      list: {
        count: 2,
        data: [
          request({ status: "SUBMITTED" }),
          request({ id: "req-2", status: "RETURNED" }),
        ],
      } as never,
    });
    render(await MyLeavePage(params("gaa", "1")));
    const links = screen.getAllByRole("link", { name: CHANGE });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/gaa/me/leave/req-2",
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("was sent");
  });

  it("links to the request form", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: true,
      list: { count: 0, page: 1, size: 50, data: [] } as never,
    });
    render(await MyLeavePage(params("gaa")));
    expect(screen.getByRole("link", { name: "Request leave" })).toHaveAttribute(
      "href",
      "/gaa/me/leave/new"
    );
  });

  it("says plainly when there are no requests", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: true,
      list: { count: 0, page: 1, size: 50, data: [] } as never,
    });
    render(await MyLeavePage(params("gaa")));
    expect(screen.getByText("No leave requests yet.")).toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyLeavePage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your leave requests"
    );
    expect(
      screen.queryByText("No leave requests yet.")
    ).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading leave", async () => {
    render(await MyLeavePage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyLeaveRequests).not.toHaveBeenCalled();
  });

  it("falls back to the request's own status when there is no workflow status", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: true,
      list: {
        count: 3,
        page: 1,
        size: 50,
        data: [
          request({ status: "APPROVED", workflow_status: null }),
          request({ status: "CANCELLED", workflow_status: null }),
          request({ status: "SUBMITTED", workflow_status: null }),
        ],
      } as never,
    });
    render(await MyLeavePage(params("gaa")));
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Approved");
    expect(rows[1]).toHaveTextContent("Cancelled");
    expect(rows[2]).toHaveTextContent("Waiting for approval");
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
  });

  it("says how many are shown when there are more than one page", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: true,
      list: { count: 72, page: 1, size: 50, data: [request({})] } as never,
    });
    render(await MyLeavePage(params("gaa")));
    expect(screen.getByText("Showing 1 of 72 requests.")).toBeInTheDocument();
  });

  it("says there is no employment record, without an alert", async () => {
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    render(await MyLeavePage(params("gaa")));
    expect(screen.getByText(NO_RECORD)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
