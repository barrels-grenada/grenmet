import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyDeductions } from "@/lib/hr-my-deductions";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import MyDeductionsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("./actions", () => ({ confirmDeductionAction: vi.fn() }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-my-deductions", () => ({ loadMyDeductions: vi.fn() }));

const GAA = {
  id: "gaa",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

function params(orgSlug: string, done?: string) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve({ done }),
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyDeductions).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("my deductions (/<orgSlug>/me/deductions)", () => {
  it("lists deductions with their confirmation state", async () => {
    vi.mocked(loadMyDeductions).mockResolvedValue({
      ok: true,
      deductions: [
        {
          id: "d1",
          deduction_code: "UNION",
          deduction_name: "Union dues",
          effective_from: "2026-01-01",
          effective_to: null,
          authorisation_reference: null,
          employee_confirmed_at: null,
        },
        {
          id: "d3",
          deduction_code: "LOAN",
          deduction_name: "Staff loan",
          effective_from: "2026-03-01",
          effective_to: null,
          authorisation_reference: "ref",
          employee_confirmed_at: null,
        },
        {
          id: "d2",
          deduction_code: "COOP",
          deduction_name: "Credit union",
          effective_from: "2026-02-01",
          effective_to: "2026-12-31",
          authorisation_reference: "ref",
          employee_confirmed_at: "2026-02-02T00:00:00Z",
        },
      ] as never,
    });
    render(await MyDeductionsPage(params("gaa")));
    const rows = within(
      screen.getByRole("list", { name: "Deductions" })
    ).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Union dues");
    expect(rows[0]).toHaveTextContent("Not confirmed yet");
    expect(rows[0]).toHaveTextContent(
      "HR must record your signed authorisation first"
    );
    expect(within(rows[0] as HTMLElement).queryByRole("button")).toBeNull();
    expect(
      within(rows[1] as HTMLElement).getByRole("button", {
        name: "I confirm this deduction",
      })
    ).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent("Confirmed");
    expect(rows[2]).toHaveTextContent("31 December 2026");
    expect(within(rows[2] as HTMLElement).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Deduction confirmed.")).toBeNull();
  });

  it("says that a deduction was confirmed", async () => {
    vi.mocked(loadMyDeductions).mockResolvedValue({
      ok: true,
      deductions: [],
    });
    render(await MyDeductionsPage(params("gaa", "confirmed")));
    expect(screen.getByText("Deduction confirmed.")).toBeInTheDocument();
  });

  it("says plainly when there are none", async () => {
    vi.mocked(loadMyDeductions).mockResolvedValue({
      ok: true,
      deductions: [],
    });
    render(await MyDeductionsPage(params("gaa")));
    expect(
      screen.getByText("No deductions set up for you.")
    ).toBeInTheDocument();
  });

  it("explains a refusal without an alert", async () => {
    vi.mocked(loadMyDeductions).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await MyDeductionsPage(params("gaa")));
    expect(
      screen.getByText("Deductions are not available to you")
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadMyDeductions).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyDeductionsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your deductions"
    );
    expect(
      screen.queryByText("No deductions set up for you.")
    ).not.toBeInTheDocument();
  });

  it("refuses a foreign slug without reading", async () => {
    render(await MyDeductionsPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyDeductions).not.toHaveBeenCalled();
  });
});
