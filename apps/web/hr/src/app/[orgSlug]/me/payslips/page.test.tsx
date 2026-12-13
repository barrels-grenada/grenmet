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

function slip(overrides: Record<string, unknown>) {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    period_id: "55555555-5555-4555-8555-555555555555",
    user_id: "22222222-2222-4222-8222-222222222222",
    period_start: "2026-12-01",
    period_end: "2026-12-15",
    employee_name: "Staff",
    net_minor: 123_456,
    currency: "XCD",
    sha256: "x",
    issued_at: "2026-12-16T00:00:00Z",
    ...overrides,
  };
}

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
  it("lists own payslips with period and net pay", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: true,
      list: { data: [slip({})] } as never,
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(loadMyPayslips).toHaveBeenCalledWith("tok-1");
    const rows = within(
      screen.getByRole("list", { name: "Payslips" })
    ).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("1 December 2026 to 15 December 2026");
    expect(rows[0]).toHaveTextContent("Net pay");
    expect(rows[0]).toHaveTextContent("1,234.56");
  });

  it("says plainly when none are issued", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: true,
      list: { data: [] } as never,
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(
      screen.getByText("No payslips have been issued to you yet.")
    ).toBeInTheDocument();
  });

  it("asks for two-step sign-in instead of showing an empty list", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: false,
      reason: "step-up",
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "two-step verification"
    );
    expect(screen.queryByRole("list", { name: "Payslips" })).toBeNull();
  });

  it("shows an alert when the read fails", async () => {
    vi.mocked(loadMyPayslips).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyPayslipsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your payslips"
    );
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await MyPayslipsPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyPayslips).not.toHaveBeenCalled();
  });
});
