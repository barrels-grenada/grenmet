import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadPayPeriods } from "@/lib/hr-payroll-periods";
import PayrollPage from "./page";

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
vi.mock("@/lib/hr-access", async (original) => ({
  ...(await original<typeof import("@/lib/hr-access")>()),
  loadMyPermissionKeys: vi.fn(),
}));
vi.mock("@/lib/hr-payroll-periods", () => ({
  loadPayPeriods: vi.fn(),
  PAY_PERIODS_PER_PAGE: 50,
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};

function params(orgSlug: string, query: Record<string, string> = {}) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve(query),
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadPayPeriods).mockReset();
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    keys: new Set(),
    ok: true,
  });
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("payroll (/<orgSlug>/payroll)", () => {
  it("lists periods with their status and no amounts", async () => {
    vi.mocked(loadPayPeriods).mockResolvedValue({
      ok: true,
      periods: [
        {
          id: "p1",
          calendar_name: "Monthly",
          start_date: "2026-11-01",
          end_date: "2026-11-30",
          status: "IN_REVIEW",
        },
      ] as never,
      total: 1,
    });
    render(await PayrollPage(params("gaa")));
    expect(loadPayPeriods).toHaveBeenCalledWith("tok-1", GAA.id, 1);
    const row = within(
      screen.getByRole("list", { name: "Pay periods" })
    ).getByRole("listitem");
    expect(row).toHaveTextContent("1 November 2026 to 30 November 2026");
    expect(row).toHaveTextContent("Awaiting approval");
  });

  it("says plainly when there are none", async () => {
    vi.mocked(loadPayPeriods).mockResolvedValue({
      ok: true,
      periods: [],
      total: 0,
    });
    render(await PayrollPage(params("gaa")));
    expect(screen.getByText("No pay periods yet.")).toBeInTheDocument();
  });

  it("explains a refusal without an alert", async () => {
    vi.mocked(loadPayPeriods).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await PayrollPage(params("gaa")));
    expect(
      screen.getByText("No payroll access in this organisation")
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadPayPeriods).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await PayrollPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the pay periods"
    );
    expect(screen.queryByText("No pay periods yet.")).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await PayrollPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadPayPeriods).not.toHaveBeenCalled();
  });

  it("shows older periods on further pages", async () => {
    vi.mocked(loadPayPeriods).mockResolvedValue({
      ok: true,
      periods: [],
      total: 73,
    });
    render(await PayrollPage(params("gaa", { page: "2" })));
    expect(loadPayPeriods).toHaveBeenCalledWith("tok-1", GAA.id, 2);
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(screen.queryByText("No pay periods yet.")).toBeNull();
  });
});
