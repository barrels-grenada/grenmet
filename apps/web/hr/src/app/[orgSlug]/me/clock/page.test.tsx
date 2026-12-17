import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import ClockPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("./actions", () => ({ clockAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

function props(orgSlug: string, site?: string) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve({ site }),
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("clock (/<orgSlug>/me/clock)", () => {
  it("asks for the code when none came from the link", async () => {
    render(await ClockPage(props("gaa")));
    expect(screen.getByLabelText("Clock point code")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clock in or out" })
    ).toBeInTheDocument();
  });

  it("hides the code field when the link carried one", async () => {
    render(await ClockPage(props("gaa", "clock-code-1")));
    expect(screen.queryByLabelText("Clock point code")).toBeNull();
    expect(document.querySelector('input[name="code"]')).toHaveValue(
      "clock-code-1"
    );
    expect(
      (
        document.querySelector(
          'input[name="idempotency_key"]'
        ) as HTMLInputElement
      ).value.startsWith("clock-")
    ).toBe(true);
  });

  it("gives a foreign slug no form", async () => {
    render(await ClockPage(props("other")));
    expect(
      screen.queryByRole("button", { name: "Clock in or out" })
    ).toBeNull();
  });
});
