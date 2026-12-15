import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import AdvancedPage from "./page";

const envMock = vi.hoisted(() => ({
  GAA_ADMIN_APP_URL: "http://localhost:3001" as string | undefined,
}));
vi.mock("@/env", () => ({ env: envMock }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(),
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  envMock.GAA_ADMIN_APP_URL = "http://localhost:3001";
  vi.mocked(loadMyOrganisations).mockReset();
});

describe("advanced (/<orgSlug>/advanced)", () => {
  it("links each advanced screen to the staff portal", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    render(await AdvancedPage(params("gaa")));

    expect(
      screen.getByRole("heading", { level: 1, name: "Advanced" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "More HR setup tools" })
    ).toHaveAttribute("href", "http://localhost:3001/hr-setup");
    expect(screen.getByRole("link", { name: "Payroll" })).toHaveAttribute(
      "href",
      "http://localhost:3001/hr/payroll"
    );
  });

  it("shows no access for an organisation outside the person's list", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    render(await AdvancedPage(params("other")));

    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Payroll" })).toBeNull();
  });

  it("shows names without links when the portal address is unset or invalid", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    for (const value of [undefined, "not a url"]) {
      envMock.GAA_ADMIN_APP_URL = value;
      const { unmount } = render(await AdvancedPage(params("gaa")));
      expect(screen.getByText("Payroll").tagName).toBe("SPAN");
      expect(screen.queryByRole("link", { name: "Payroll" })).toBeNull();
      unmount();
    }
  });
});
