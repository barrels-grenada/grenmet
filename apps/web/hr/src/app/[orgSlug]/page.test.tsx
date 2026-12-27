import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadLeaveWaiting,
  loadPayrollSection,
  loadRosterCover,
} from "@/lib/hr-dashboard";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { requireSession } from "@/lib/session";
import OrganisationHomePage from "./page";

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
vi.mock("@/lib/hr-dashboard", () => ({
  loadLeaveWaiting: vi.fn(async () => ({ ok: false, reason: "not-granted" })),
  loadPayrollSection: vi.fn(async () => ({ ok: false, reason: "not-granted" })),
  loadRosterCover: vi.fn(async () => ({ ok: false, reason: "not-granted" })),
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "DEPARTMENT" as const,
};
const GMS = {
  id: "33333333-3333-4333-8333-333333333333",
  slug: "gms",
  name: "Grenada Meteorological Service",
  scope: "SELF" as const,
};

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  for (const loader of [
    loadLeaveWaiting,
    loadPayrollSection,
    loadRosterCover,
  ]) {
    vi.mocked(loader).mockClear();
  }
});

describe("organisation home (/<orgSlug>)", () => {
  it("links to the roster of the organisation it shows", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA, GMS],
    });
    render(await OrganisationHomePage(params("gaa")));

    expect(
      screen.getByRole("link", { name: "Open the roster" })
    ).toHaveAttribute("href", "/gaa/roster");
  });

  it("loads each section for the organisation's own id", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA, GMS],
    });
    await OrganisationHomePage(params("gaa"));

    for (const loader of [
      loadLeaveWaiting,
      loadPayrollSection,
      loadRosterCover,
    ]) {
      expect(loader).toHaveBeenCalledWith("tok-1", GAA.id);
      expect(loader).not.toHaveBeenCalledWith("tok-1", GMS.id);
    }
  });

  it("loads nothing for an organisation outside the person's list", async () => {
    vi.mocked(loadLeaveWaiting).mockClear();
    vi.mocked(loadPayrollSection).mockClear();
    vi.mocked(loadRosterCover).mockClear();
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GMS],
    });
    await OrganisationHomePage(params("gaa"));

    expect(loadLeaveWaiting).not.toHaveBeenCalled();
    expect(loadPayrollSection).not.toHaveBeenCalled();
    expect(loadRosterCover).not.toHaveBeenCalled();
  });

  it("leaves out every section the person has no access to", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    render(await OrganisationHomePage(params("gaa")));

    expect(
      screen.queryByRole("heading", { name: "Leave to approve" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Payroll period" })
    ).not.toBeInTheDocument();
  });

  it("shows the organisation the person belongs to, with their access", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA, GMS],
    });
    render(await OrganisationHomePage(params("gaa")));

    expect(
      screen.getByRole("heading", { level: 1, name: "Today" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${GAA.name} · Your access: Your department`)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "All organisations" })
    ).toHaveAttribute("href", "/");
  });

  it("refuses an organisation outside the person's list, without saying whether it exists", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GMS],
    });
    render(await OrganisationHomePage(params("gaa")));

    expect(
      screen.getByRole("heading", { name: "No access to this organisation" })
    ).toBeInTheDocument();
    expect(screen.queryByText(GAA.name)).not.toBeInTheDocument();
  });

  it("shows the no-access state when the person has no organisations", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [],
    });
    render(await OrganisationHomePage(params("gaa")));

    expect(screen.getByText("No HR access yet")).toBeInTheDocument();
  });

  it("says the organisation could not load when the read fails", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({ ok: false });
    render(await OrganisationHomePage(params("gaa")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load this organisation just now"
    );
  });
});

// Last: the tab stays closed for every page after it.
describe("a tab that another person opened", () => {
  it("does not show the page", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
    render(await OrganisationHomePage(params("gaa"))).unmount();
    vi.mocked(requireSession).mockResolvedValueOnce({
      accessToken: "tok-2",
      email: "ben@example.com",
      name: "Ben",
      userId: "44444444-4444-4444-8444-444444444444",
    });
    render(await OrganisationHomePage(params("gaa")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Somebody else is signed in now"
    );
    expect(screen.queryByRole("link", { name: "Open the roster" })).toBeNull();
  });
});
