import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import FormsPage from "./page";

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

describe("forms (/<orgSlug>/forms)", () => {
  it("lists the forms for an organisation of the person", async () => {
    render(await FormsPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
    expect(screen.getByRole("list", { name: "HR forms" })).toHaveTextContent(
      "Leave application"
    );
  });

  it("links the absentee report, leave form and shift exchange to this app", async () => {
    render(await FormsPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
    expect(
      screen.getByRole("link", { name: "Absentee report" })
    ).toHaveAttribute("href", "/gaa/forms/absentee/new");
    expect(
      screen.getByRole("link", { name: "Leave application" })
    ).toHaveAttribute("href", "/gaa/me/leave/new");
    expect(
      screen.getByRole("link", { name: "Shift exchange" })
    ).toHaveAttribute("href", "/gaa/forms/shift-exchange/new");
  });

  it("links the daily status report to this app", async () => {
    render(await FormsPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
    expect(
      screen.getByRole("link", { name: "Daily status report" })
    ).toHaveAttribute("href", "/gaa/forms/status/new");
  });

  it("links the lists where drafts and sent forms are found again", async () => {
    render(await FormsPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
    for (const [name, path] of [
      ["My leave", "me/leave"],
      ["My shift exchanges", "forms/shift-exchange"],
      ["My absentee reports", "forms/absentee"],
      ["Daily status reports", "forms/status"],
    ] as const) {
      expect(screen.getByRole("link", { name })).toHaveAttribute(
        "href",
        `/gaa/${path}`
      );
    }
  });

  it("links time sheets and parking to this app", async () => {
    render(await FormsPage({ params: Promise.resolve({ orgSlug: "gaa" }) }));
    expect(screen.getByRole("link", { name: "Timesheet" })).toHaveAttribute(
      "href",
      "/gaa/me/timesheets/new"
    );
    expect(
      screen.getByRole("link", { name: "Parking application" })
    ).toHaveAttribute("href", "/gaa/me/parking");
  });

  it("refuses a foreign slug", async () => {
    render(await FormsPage({ params: Promise.resolve({ orgSlug: "x" }) }));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "HR forms" })).toBeNull();
  });
});
