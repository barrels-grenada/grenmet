import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyPayslips } from "@/lib/hr-my-payslips";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import MyPayslipsPage from "./page";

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
vi.mock("@/lib/hr-my-payslips", () => ({ loadMyPayslips: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};
const TWO_STEP = /two-step verification/u;
const SLIP_ID = "44444444-4444-4444-8444-444444444444";

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyPayslips).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("my payslips (/<orgSlug>/me/payslips)", () => {
  it("lists payslips with the period, net pay and a PDF link through this app", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: true,
      list: {
        data: [
          {
            id: SLIP_ID,
            period_id: "p1",
            user_id: "u1",
            period_start: "2026-11-01",
            period_end: "2026-11-30",
            employee_name: "Staff Member",
            net_minor: 123_450,
            currency: "XCD",
            sha256: "abc",
            issued_at: "2026-12-01T00:00:00Z",
          },
        ],
      } as never,
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(loadMyPayslips).toHaveBeenCalledWith("tok-1");
    const rows = within(
      screen.getByRole("list", { name: "Payslips" })
    ).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("1 November 2026 to 30 November 2026");
    expect(rows[0]).toHaveTextContent("Net pay XCD 1,234.50");
    expect(
      screen.getByRole("link", {
        name: "Download payslip for 1 November 2026 to 30 November 2026",
      })
    ).toHaveAttribute("href", `/gaa/me/payslips/${SLIP_ID}/pdf`);
  });

  it("says plainly when there are none", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: true,
      list: { data: [] } as never,
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(screen.getByText("No payslips yet.")).toBeInTheDocument();
  });

  it("explains two-step verification when the API refuses, with no amounts", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(
      screen.getByText("Payslips are not available to this sign-in")
    ).toBeInTheDocument();
    expect(screen.getByText(TWO_STEP)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your payslips"
    );
    expect(screen.queryByText("No payslips yet.")).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await MyPayslipsPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyPayslips).not.toHaveBeenCalled();
  });
});
