import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import ReportsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("reports (/<orgSlug>/reports)", () => {
  it("lists the reports for an organisation of the person", async () => {
    render(await ReportsPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
    expect(screen.getByRole("list", { name: "HR reports" })).toHaveTextContent(
      "Roster"
    );
  });

  it("refuses a foreign slug", async () => {
    render(await ReportsPage({ params: Promise.resolve({ orgSlug: "x" }) }));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "HR reports" })).toBeNull();
  });
});
