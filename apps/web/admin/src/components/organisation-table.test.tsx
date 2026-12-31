import type { OrganisationAdminPublic } from "@barrelsgd/api-client";
import { AuthApiError } from "@barrelsgd/auth";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  OrganisationResults,
  OrganisationTable,
} from "@/components/organisation-table";

const api = vi.hoisted(() => ({
  listOrganisations: vi.fn(),
  ORGANISATIONS_PAGE_SIZE: 25,
}));
vi.mock("@/lib/api", () => api);

const dates = {
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
};
const rows: OrganisationAdminPublic[] = [
  {
    ...dates,
    id: "gaa",
    slug: "gaa",
    name: "Grenada Airports Authority",
    kind: "client",
    status: "active",
    active_member_count: 12,
    verified_at: "2026-10-01T00:00:00Z",
  },
  {
    ...dates,
    id: "org_0123456789abcdef",
    slug: "spice-isle-tours",
    name: "Spice Isle Tours",
    kind: "business",
    status: "suspended",
    active_member_count: 0,
    verified_at: null,
  },
];

describe("OrganisationResults", () => {
  const reader = {
    accessToken: "token",
    filters: { page: 2, q: "air", status: "active", kind: "client" },
    isSuperuser: false,
  };

  it("keeps filters when paging and shows plain names", async () => {
    api.listOrganisations.mockResolvedValueOnce({ count: 51, data: rows });
    render(await OrganisationResults(reader));
    expect(api.listOrganisations).toHaveBeenCalledWith("token", reader.filters);
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Grenada Airports Authority")).toBeInTheDocument();
    expect(table.queryByRole("link")).toBeNull();
    const next = screen.getByRole("link", { name: "Go to next page" });
    expect(next).toHaveAttribute(
      "href",
      "/organisations?q=air&status=active&kind=client&page=3"
    );
  });

  it("offers the first page when the requested page no longer exists", async () => {
    api.listOrganisations.mockResolvedValueOnce({ count: 1, data: [] });
    render(await OrganisationResults(reader));
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/organisations?q=air&status=active&kind=client&page=1"
    );
  });

  it("distinguishes a refused read from an empty result", async () => {
    const denied = new AuthApiError(403, "denied");
    api.listOrganisations.mockRejectedValueOnce(denied);
    render(await OrganisationResults(reader));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your account cannot list organisations."
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([
    ["mfa_enrolment_required", "Set up two-step verification"],
    ["Sign in again with your authenticator or recovery code", "Sign in again"],
  ])(
    "says what to do when two-step sign-in is missing (%s)",
    async (...args) => {
      const [detail, words] = args;
      api.listOrganisations.mockRejectedValueOnce(
        new AuthApiError(403, detail)
      );
      render(await OrganisationResults(reader));
      expect(screen.getByRole("alert")).toHaveTextContent(words);
    }
  );

  it("lets unexpected failures reach the console error boundary", async () => {
    const error = new Error("unavailable");
    api.listOrganisations.mockRejectedValueOnce(error);
    await expect(OrganisationResults(reader)).rejects.toBe(error);
  });
});

describe("OrganisationTable", () => {
  it("gives readers no creation prompt on an empty platform", () => {
    render(<OrganisationTable isSuperuser={false} rows={[]} />);
    const empty = screen.getByRole("status");
    expect(empty).toHaveTextContent("No organisations yet");
    expect(empty).not.toHaveTextContent("Create the first organisation");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("offers readers only Clear filters when nothing matches", () => {
    render(<OrganisationTable filtered isSuperuser={false} rows={[]} />);
    expect(screen.getByRole("link")).toHaveAccessibleName("Clear filters");
    expect(screen.getByRole("link")).toHaveAttribute("href", "/organisations");
  });

  it("lists each organisation with link, status, members and verification", () => {
    render(<OrganisationTable isSuperuser rows={rows} />);
    const [, first, second] = screen.getAllByRole("row");

    expect(
      within(first as HTMLElement)
        .getByRole("link", { name: "Grenada Airports Authority" })
        .getAttribute("href")
    ).toBe("/organisations/gaa");
    expect(within(first as HTMLElement).getByText("Active")).toBeTruthy();
    expect(within(first as HTMLElement).getByText("12")).toBeTruthy();
    expect(within(first as HTMLElement).getByText("Verified")).toBeTruthy();

    expect(
      within(second as HTMLElement)
        .getByRole("link", { name: "Spice Isle Tours" })
        .getAttribute("href")
    ).toBe("/organisations/org_0123456789abcdef");
    expect(within(second as HTMLElement).getByText("Suspended")).toBeTruthy();
    expect(
      within(second as HTMLElement).getByText("Not verified")
    ).toBeTruthy();
  });

  it("explains a filtered empty list and offers clear filters and a new organisation", () => {
    render(<OrganisationTable filtered isSuperuser rows={[]} />);
    expect(screen.getByRole("status").textContent).toContain(
      "No organisations match"
    );
    expect(
      screen.getByRole("link", { name: "Clear filters" }).getAttribute("href")
    ).toBe("/organisations");
    expect(
      screen
        .getByRole("link", { name: "New organisation" })
        .getAttribute("href")
    ).toBe("/organisations/new");
  });

  it("explains an empty platform without offering to clear anything", () => {
    render(<OrganisationTable isSuperuser rows={[]} />);
    expect(screen.getByText("No organisations yet")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Clear filters" })).toBeNull();
    expect(screen.getByRole("link", { name: "New organisation" })).toBeTruthy();
  });
});
