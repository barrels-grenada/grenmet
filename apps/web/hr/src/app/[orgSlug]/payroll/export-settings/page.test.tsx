import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadExportSettings } from "@/lib/hr-payroll-config";
import ExportSettingsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-payroll-config", () => ({ loadExportSettings: vi.fn() }));

const NO_ACCESS = /You have no access to/u;
const GAA = {
  id: "gaa-id",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const params = (orgSlug: string) => ({ params: Promise.resolve({ orgSlug }) });

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadExportSettings).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("export settings (/<orgSlug>/payroll/export-settings)", () => {
  it("lists the bank columns and GL codes, with Not set for blanks", async () => {
    vi.mocked(loadExportSettings).mockResolvedValue({
      ok: true,
      data: {
        organisation_id: "gaa-id",
        bank_columns: ["employee_name", "mystery_key"],
        gl_accounts: { NET_PAY_PAYABLE: "2100" },
        available_bank_columns: [],
      },
    });
    render(await ExportSettingsPage(params("gaa")));
    expect(loadExportSettings).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(screen.getByText("Employee name")).toBeInTheDocument();
    expect(screen.getByText("mystery_key")).toBeInTheDocument();
    expect(screen.getByText("2100")).toBeInTheDocument();
    expect(screen.getAllByText("Not set").length).toBeGreaterThan(0);
  });

  it("explains a refusal without an alert", async () => {
    vi.mocked(loadExportSettings).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await ExportSettingsPage(params("gaa")));
    expect(screen.getByText(NO_ACCESS)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("alerts when the read fails", async () => {
    vi.mocked(loadExportSettings).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await ExportSettingsPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load export settings"
    );
  });

  it("refuses a foreign slug without reading", async () => {
    render(await ExportSettingsPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadExportSettings).not.toHaveBeenCalled();
  });
});
