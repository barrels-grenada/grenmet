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
    workflow_status: "PENDING",
    ...overrides,
  };
}

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyLeaveRequests).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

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
});
