import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { loadPaySummary } from "@/lib/hr-payroll-work";
import PeriodPayPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(async () => ({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "ALL", slug: "gaa" }],
  })),
}));
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));
vi.mock("@/lib/hr-payroll-period", () => ({ loadPayPeriod: vi.fn() }));
vi.mock("@/lib/hr-payroll-work", () => ({
  loadPaySummary: vi.fn(),
  loadPeriodPayslips: vi.fn(),
}));

const MONEY = /XCD/u;
const WRONG_CODE = /That code is not right/u;
const PERIOD = "33333333-3333-4333-8333-333333333333";

function open(query: Record<string, string> = {}) {
  return PeriodPayPage({
    params: Promise.resolve({ orgSlug: "gaa", periodId: PERIOD }),
    searchParams: Promise.resolve(query),
  });
}

function stand(status: string) {
  vi.mocked(loadPayPeriod).mockResolvedValue({
    detail: {
      period: {
        end_date: "2027-01-31",
        start_date: "2027-01-01",
        status,
        submitted_at: null,
      },
      prepared_by_caller: false,
    },
    ok: true,
  } as never);
}

beforeEach(() => {
  stand("APPROVED");
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    keys: new Set(["hr.payroll.approve", "hr.payroll.export"]),
    ok: true,
  });
  vi.mocked(loadPaySummary).mockResolvedValue({
    data: {
      blocking_tables: [],
      currency: "XCD",
      employees: [
        {
          deductions: [{ category: "INCOME_TAX" }],
          employee_deductions_minor: 10_000,
          employee_name: "Ann",
          employer_contributions_minor: 5000,
          gross_minor: 100_000,
          net_minor: 90_000,
          shortfall_minor: 0,
          unpriced_line_count: 0,
          user_id: "u-1",
        },
      ],
      issue_approved_at: null,
      provisional_figures: false,
    },
    ok: true,
  } as never);
});

describe("the pay of a period", () => {
  it("shows the pay, the approval and the files", async () => {
    render(await open());
    expect(screen.getByText("XCD 900.00 net")).toBeInTheDocument();
    for (const name of [
      "Approve for issue",
      "Update the table states",
      "Bank transfer file (CSV)",
      "Accounts journal (CSV)",
    ]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(screen.queryByText("Confirm it's you")).toBeNull();
  });

  it("offers no approval and no files to somebody who only reads", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue({
      keys: new Set(),
      ok: true,
    });
    render(await open());
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText("You do not have the payroll approval permission.")
    ).toBeInTheDocument();
  });

  it("offers neither before the hours are approved", async () => {
    stand("IN_REVIEW");
    render(await open());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("asks for a code first, and shows no amount until then", async () => {
    vi.mocked(loadPaySummary).mockResolvedValue({
      ok: false,
      reason: "step-up",
    });
    render(await open({ step_up: "wrong-code" }));
    expect(screen.getByText("Confirm it's you")).toBeInTheDocument();
    expect(screen.getByText(WRONG_CODE)).toBeInTheDocument();
    expect(screen.queryByText(MONEY)).toBeNull();
  });

  it("asks for a code when a file needs it", async () => {
    render(await open({ file: "confirm" }));
    expect(screen.getByText("Confirm it's you")).toBeInTheDocument();
  });

  it("shows no pay of a period that is not of this organisation", async () => {
    vi.mocked(loadPayPeriod).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await open());
    expect(
      screen.getByText("No access to this pay period")
    ).toBeInTheDocument();
    expect(screen.queryByText(MONEY)).toBeNull();
  });
});
