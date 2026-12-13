import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import PayPeriodPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-payroll-period", () => ({ loadPayPeriod: vi.fn() }));

const GAA = {
  id: "gaa",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const PERIOD_ID = "33333333-3333-4333-8333-333333333333";

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug, periodId: PERIOD_ID }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadPayPeriod).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("pay period (/<orgSlug>/payroll/<periodId>)", () => {
  it("shows status and quantities, no amounts", async () => {
    vi.mocked(loadPayPeriod).mockResolvedValue({
      ok: true,
      detail: {
        period: {
          id: PERIOD_ID,
          calendar_name: "Monthly",
          start_date: "2026-11-01",
          end_date: "2026-11-30",
          status: "IN_REVIEW",
        },
        totals: [
          {
            pay_item_id: "i1",
            code: "OT",
            name: "Overtime",
            unit: "HOURS",
            rule_state: "CONFIRMED",
            run_kind: "REGULAR",
            quantity: "12.50",
            line_count: 3,
          },
        ],
        employee_count: 4,
        line_count: 3,
        allowed_actions: ["approve"],
        prepared_by_caller: false,
        overtime_bands_available: true,
      } as never,
    });
    render(await PayPeriodPage(params("gaa")));
    expect(loadPayPeriod).toHaveBeenCalledWith("tok-1", GAA.id, PERIOD_ID);
    expect(screen.getByText("Awaiting approval")).toBeInTheDocument();
    const row = within(
      screen.getByRole("list", { name: "Pay item totals" })
    ).getByRole("listitem");
    expect(row).toHaveTextContent("Overtime");
    expect(row).toHaveTextContent("12.50 hours");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("explains a refusal without an alert", async () => {
    vi.mocked(loadPayPeriod).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await PayPeriodPage(params("gaa")));
    expect(
      screen.getByText("No access to this pay period")
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an alert when the read fails", async () => {
    vi.mocked(loadPayPeriod).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await PayPeriodPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load this pay period"
    );
  });

  it("refuses a foreign slug without reading", async () => {
    render(await PayPeriodPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadPayPeriod).not.toHaveBeenCalled();
  });
});
