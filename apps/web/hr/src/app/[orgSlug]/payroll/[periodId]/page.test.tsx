import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { loadLineChoices, loadPayLines } from "@/lib/hr-payroll-work";
import PayPeriodPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-payroll-period", () => ({ loadPayPeriod: vi.fn() }));
vi.mock("@/lib/hr-payroll-work", async (original) => ({
  ...(await original<typeof import("@/lib/hr-payroll-work")>()),
  loadLineChoices: vi.fn(),
  loadPayLines: vi.fn(),
}));

const GAA = {
  id: "gaa",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const MONEY = /XCD/u;
const SOMEBODY_ELSE = "Someone else must approve this period.";
const REMOVE = /^Remove/u;
const PERIOD_ID = "33333333-3333-4333-8333-333333333333";

function params(orgSlug: string, query: Record<string, string> = {}) {
  return {
    params: Promise.resolve({ orgSlug, periodId: PERIOD_ID }),
    searchParams: Promise.resolve(query),
  };
}

function period(
  status: string,
  allowed: string[],
  more: Record<string, unknown> = {}
) {
  vi.mocked(loadPayPeriod).mockResolvedValue({
    ok: true,
    detail: {
      period: {
        id: PERIOD_ID,
        calendar_name: "Monthly",
        start_date: "2026-11-01",
        end_date: "2026-11-30",
        status,
        submitted_at: null,
      },
      totals: [
        {
          pay_item_id: "i1",
          code: "OT",
          name: "Overtime",
          unit: "HOURS",
          rule_state: "PROVISIONAL",
          run_kind: "REGULAR",
          quantity: "12.50",
          line_count: 3,
        },
      ],
      employee_count: 4,
      line_count: 3,
      allowed_actions: allowed,
      prepared_by_caller: false,
      overtime_bands_available: true,
      ...more,
    } as never,
  });
}

function line(kind: string, name: string) {
  return {
    id: `line-${name}`,
    employee_name: name,
    employee_number: null,
    line_kind: kind,
    pay_item_name: "Call-out",
    quantity: "2",
    reason: "Storm",
    rule_state: "CONFIRMED",
    run_kind: "REGULAR",
    unit: "COUNT",
    work_date: "2026-11-03",
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadPayPeriod).mockReset();
  vi.mocked(loadPayLines).mockReset();
  vi.mocked(loadPayLines).mockResolvedValue({
    data: { count: 0, data: [] },
    ok: true,
  });
  vi.mocked(loadLineChoices).mockReset();
  vi.mocked(loadLineChoices).mockResolvedValue({
    data: { items: [], people: [] },
    ok: true,
  });
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("pay period (/<orgSlug>/payroll/<periodId>)", () => {
  it("shows status and quantities, no amounts", async () => {
    period("IN_REVIEW", ["approve", "return"]);
    render(await PayPeriodPage(params("gaa")));
    expect(loadPayPeriod).toHaveBeenCalledWith("tok-1", GAA.id, PERIOD_ID);
    expect(screen.getByText("Awaiting approval")).toBeInTheDocument();
    const row = within(
      screen.getByRole("list", { name: "This period" })
    ).getByRole("listitem");
    expect(row).toHaveTextContent("Overtime");
    expect(row).toHaveTextContent("12.50 hours");
    expect(row).toHaveTextContent("Provisional");
    expect(screen.queryByText(MONEY)).toBeNull();
  });

  it.each([
    [
      "OPEN",
      ["compute", "add_line", "submit"],
      ["Work out the hours", "Send for approval", "Add a line by hand"],
    ],
    [
      "IN_REVIEW",
      ["approve", "return"],
      ["Approve the hours", "Return to the preparer"],
    ],
    ["EXPORTED", ["export", "close"], ["Hours file (CSV)", "Close the period"]],
  ])(
    "offers for %s only what the API allows",
    async (status, allowed, names) => {
      period(status, allowed);
      render(await PayPeriodPage(params("gaa")));
      expect(
        screen
          .getAllByRole("form")
          .map((form) => form.getAttribute("aria-label"))
      ).toEqual(names);
    }
  );

  it("offers nothing to somebody who only reads", async () => {
    period("OPEN", []);
    render(await PayPeriodPage(params("gaa")));
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByText("Next step")).toBeNull();
    expect(loadLineChoices).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "explains who approves when the caller worked on the period (submitted it: %s)",
    async (submitted) => {
      period("IN_REVIEW", [], {
        prepared_by_caller: submitted,
        review_blocked_by_caller: true,
      });
      render(await PayPeriodPage(params("gaa")));
      expect(screen.getByText(SOMEBODY_ELSE)).toBeInTheDocument();
      expect(screen.getByText("12.50 hours")).toBeInTheDocument();
      expect(screen.queryByRole("form")).toBeNull();
    }
  );

  it("removes only lines entered by hand, and only while the period is open", async () => {
    vi.mocked(loadPayLines).mockResolvedValue({
      data: {
        count: 60,
        data: [line("MANUAL", "Ann"), line("COMPUTED", "Ben")],
      },
      ok: true,
    } as never);
    period("OPEN", ["compute", "add_line", "submit"]);
    const { unmount } = render(
      await PayPeriodPage(params("gaa", { page: "2" }))
    );
    expect(loadPayLines).toHaveBeenCalledWith("tok-1", PERIOD_ID, 2);
    expect(screen.getAllByRole("button", { name: REMOVE })).toHaveLength(1);
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    unmount();
    period("IN_REVIEW", ["approve"]);
    render(await PayPeriodPage(params("gaa")));
    expect(screen.queryByRole("button", { name: REMOVE })).toBeNull();
  });

  it("says what was done and why a file did not come, in fixed words only", async () => {
    period("APPROVED", ["export"]);
    const { unmount } = render(
      await PayPeriodPage(params("gaa", { done: "removed", file: "refused" }))
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "The line is removed."
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "the file is not ready"
    );
    unmount();
    render(
      await PayPeriodPage(params("gaa", { done: "<b>", file: "toString" }))
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not show failed lines as an empty list", async () => {
    vi.mocked(loadPayLines).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    period("OPEN", []);
    render(await PayPeriodPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the pay lines"
    );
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
