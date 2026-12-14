import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadPayRates } from "@/lib/hr-payroll-config";
import PayRatesPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-payroll-config", () => ({ loadPayRates: vi.fn() }));

const NO_ACCESS = /You have no access to/u;
const MONEY = /4,500\.00/u;
const GAA = {
  id: "gaa-id",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const params = (orgSlug: string) => ({ params: Promise.resolve({ orgSlug }) });
const ok = <T,>(data: T) => ({ ok: true as const, data });
const refused = { ok: false as const, reason: "not-granted" as const };

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadPayRates).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("pay rates (/<orgSlug>/payroll/rates)", () => {
  it("shows basic pay and item rates with their state in words", async () => {
    vi.mocked(loadPayRates).mockResolvedValue({
      basicPay: ok({
        data: [
          {
            id: "b1",
            employee_name: "Pat Example",
            pay_basis: "SALARIED",
            amount_minor: 450_000,
            currency: "XCD",
            standard_monthly_hours: "173.33",
            effective_from: "2026-01-01",
            effective_to: null,
          },
        ],
      }),
      rates: ok({
        data: [
          {
            id: "r1",
            pay_item_id: "i1",
            rate_kind: "HOURLY_MULTIPLIER",
            multiplier: "1.5",
            amount_minor: null,
            currency: "XCD",
            effective_from: "2026-01-01",
            effective_to: null,
            rule_state: "PROVISIONAL",
          },
        ],
      }),
      items: ok({ data: [{ id: "i1", name: "Overtime" }] }),
    } as never);
    render(await PayRatesPage(params("gaa")));
    expect(loadPayRates).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(
      within(screen.getByRole("list", { name: "Basic pay" })).getByRole(
        "listitem"
      )
    ).toHaveTextContent("Pat Example");
    expect(screen.getByText(MONEY)).toBeInTheDocument();
    const rate = within(
      screen.getByRole("list", { name: "Item rates" })
    ).getByRole("listitem");
    expect(rate).toHaveTextContent("Overtime");
    expect(rate).toHaveTextContent("1.5 times the hourly rate");
    expect(rate).toHaveTextContent("Provisional");
  });

  it("explains a refusal per section without an alert", async () => {
    vi.mocked(loadPayRates).mockResolvedValue({
      basicPay: refused,
      rates: refused,
      items: refused,
    });
    render(await PayRatesPage(params("gaa")));
    expect(screen.getAllByText(NO_ACCESS)).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when a read fails", async () => {
    vi.mocked(loadPayRates).mockResolvedValue({
      basicPay: { ok: false, reason: "unavailable" },
      rates: ok({ data: [] }),
      items: ok({ data: [], overtime_bands_available: false }),
    });
    render(await PayRatesPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load basic pay"
    );
    expect(
      screen.queryByText("No basic pay recorded yet.")
    ).not.toBeInTheDocument();
    expect(screen.getByText("No item rates recorded yet.")).toBeInTheDocument();
  });

  it("asks for a verified sign-in when the API wants a step-up", async () => {
    vi.mocked(loadPayRates).mockResolvedValue({
      basicPay: { ok: false, reason: "step-up" },
      rates: ok({ data: [] }),
      items: ok({ data: [], overtime_bands_available: false }),
    });
    render(await PayRatesPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent("two-step");
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await PayRatesPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadPayRates).not.toHaveBeenCalled();
  });
});
