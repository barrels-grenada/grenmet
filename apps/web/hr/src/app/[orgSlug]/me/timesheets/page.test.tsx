import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyTimesheets } from "@/lib/hr-my-timesheets";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import MyTimesheetsPage from "./page";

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
vi.mock("@/lib/hr-my-timesheets", () => ({ loadMyTimesheets: vi.fn() }));

vi.mock("./actions", () => ({ deleteDraftAction: vi.fn() }));

const DELETE = /^Delete the draft/u;
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

function sheet(overrides: Record<string, unknown>) {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    user_id: "22222222-2222-4222-8222-222222222222",
    department_id: "dept-1",
    period_start: "2026-12-01",
    period_end: "2026-12-15",
    status: "SUBMITTED",
    ...overrides,
  };
}

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyTimesheets).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("my timesheets (/<orgSlug>/me/timesheets)", () => {
  it("offers to delete only a draft, and shows only its own notices", async () => {
    vi.mocked(loadMyTimesheets).mockResolvedValue({
      ok: true,
      list: {
        count: 2,
        data: [sheet({ status: "DRAFT" }), sheet({ id: "x" })],
        page: 1,
        size: 50,
      } as never,
    });
    const open = async (done: string) =>
      render(
        await MyTimesheetsPage({
          ...params("gaa"),
          searchParams: Promise.resolve({ done }),
        })
      );
    (await open("sent")).unmount();
    await open("constructor");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByRole("button", { name: DELETE })).toHaveLength(1);
  });

  it("lists own timesheets with period and status in words", async () => {
    vi.mocked(loadMyTimesheets).mockResolvedValue({
      ok: true,
      list: {
        count: 2,
        page: 1,
        size: 50,
        data: [sheet({}), sheet({ id: "x", status: "APPROVED" })],
      } as never,
    });
    render(await MyTimesheetsPage(params("gaa")));
    expect(loadMyTimesheets).toHaveBeenCalledWith("tok-1");
    const rows = within(
      screen.getByRole("list", { name: "Timesheets" })
    ).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("1 December 2026 to 15 December 2026");
    expect(rows[0]).toHaveTextContent("Waiting for approval");
    expect(rows[1]).toHaveTextContent("Approved");
  });

  it("says plainly when there are none", async () => {
    vi.mocked(loadMyTimesheets).mockResolvedValue({
      ok: true,
      list: { count: 0, page: 1, size: 50, data: [] } as never,
    });
    render(await MyTimesheetsPage(params("gaa")));
    expect(screen.getByText("No timesheets yet.")).toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadMyTimesheets).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyTimesheetsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your timesheets"
    );
    expect(screen.queryByText("No timesheets yet.")).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await MyTimesheetsPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyTimesheets).not.toHaveBeenCalled();
  });
});
