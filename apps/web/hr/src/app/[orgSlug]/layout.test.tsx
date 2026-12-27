import "@testing-library/jest-dom/vitest";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminShellMock, preferencesMock } from "@/test/admin-shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/gaa/staff",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@barrelsgd/admin-kit/components/admin-shell", () => adminShellMock());
vi.mock("@barrelsgd/theme/components/preferences-provider", () =>
  preferencesMock()
);
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-access", () => ({ loadMyPermissionKeys: vi.fn() }));

import { AccountForm } from "@/components/account-form";
import { OrganisationPage } from "@/components/organisation-page";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { HR_DEFAULTS } from "@/lib/hr-theme-defaults";
import { getSession } from "@/lib/session";
import OrganisationLayout from "./layout";

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const SLUG_URL = /^\/gaa(\/|$)|^\/auth\//u;
const THEME_CONTROL = /theme|dark mode|layout/iu;
const SKIP_LINK = /skip to/iu;
const params = (orgSlug: string) => Promise.resolve({ orgSlug });

function keys(...held: string[]) {
  return { ok: true as const, keys: new Set(held) };
}

function hrefs(name: string) {
  return screen
    .queryAllByRole("link", { name })
    .map((link) => link.getAttribute("href"));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSession).mockResolvedValue({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: "Sam Staff",
    userId: "22222222-2222-4222-8222-222222222222",
  });
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadMyPermissionKeys).mockResolvedValue(keys());
});

describe("organisation layout (admin shell)", () => {
  it("draws the page inside the shell with the organisation and the account menu", async () => {
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    expect(screen.getByRole("main")).toContainElement(
      screen.getByText("Page body")
    );
    expect(screen.getAllByText("Grenada Airports Authority").length).toBe(1);
    expect(
      screen.getByRole("button", {
        name: "Account menu for SS Sam Staff staff@example.com",
      })
    ).toBeInTheDocument();
    // One skip link, from the shell.
    expect(screen.getAllByRole("link", { name: SKIP_LINK })).toHaveLength(1);
  });

  it("has the forms of its pages name the person it was read for", async () => {
    const { container } = render(
      await OrganisationLayout({
        children: (
          <OrganisationPage account="22222222-2222-4222-8222-222222222222">
            <AccountForm state={{ message: "", status: "idle" }}>
              Form
            </AccountForm>
          </OrganisationPage>
        ),
        params: params("gaa"),
      })
    );
    expect(container.querySelector('input[name="page_account"]')).toHaveValue(
      "22222222-2222-4222-8222-222222222222"
    );
  });

  it("has a form in the plain frame name that person too", async () => {
    vi.mocked(loadMyOrganisations).mockResolvedValue({ ok: false });
    const { container } = render(
      await OrganisationLayout({
        children: (
          <OrganisationPage account="22222222-2222-4222-8222-222222222222">
            <AccountForm state={{ message: "", status: "idle" }}>
              Form
            </AccountForm>
          </OrganisationPage>
        ),
        params: params("gaa"),
      })
    );
    expect(container.querySelector('input[name="page_account"]')).toHaveValue(
      "22222222-2222-4222-8222-222222222222"
    );
  });

  it("puts the organisation slug in every link", async () => {
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    expect(hrefs("My record")[0]).toBe("/gaa/me");
    expect(hrefs("Leave")[0]).toBe("/gaa/me/leave");
    expect(hrefs("Roster")[0]).toBe("/gaa/roster");
    const nav = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href") ?? "")
      .filter((href) => href.startsWith("/"));
    expect(nav.length).toBeGreaterThan(0);
    for (const href of nav) {
      expect(href).toMatch(SLUG_URL);
    }
  });

  it("gives an employee with no HR keys only their own links", async () => {
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    for (const name of ["Staff", "Payroll", "Terminal", "Setup", "Payslips"]) {
      expect(screen.queryAllByRole("link", { name })).toHaveLength(0);
    }
    expect(hrefs("Forms")[0]).toBe("/gaa/forms");
  });

  it("shows Payroll to a payroll key holder and not to others", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue(
      keys("hr.payroll.prepare", "hr.payroll.read.self")
    );
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    expect(hrefs("Payroll")[0]).toBe("/gaa/payroll");
    expect(hrefs("Payslips")[0]).toBe("/gaa/me/payslips");
    expect(screen.queryAllByRole("link", { name: "Setup" })).toHaveLength(0);
    expect(screen.queryAllByRole("link", { name: "Staff" })).toHaveLength(0);
  });

  it("shows the staff, terminal and setup links to the people whose key opens them", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue(
      keys("hr.staff.read", "roster.manage", "hr.setup.manage")
    );
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    expect(hrefs("Staff")[0]).toBe("/gaa/staff");
    expect(hrefs("Terminal")[0]).toBe("/gaa/terminal");
    expect(hrefs("Setup")[0]).toBe("/gaa/setup");
    expect(screen.queryAllByRole("link", { name: "Payroll" })).toHaveLength(0);
  });

  it("keeps the shell with only the own links when the keys cannot be read", async () => {
    vi.mocked(loadMyPermissionKeys).mockResolvedValue({ ok: false });
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    expect(screen.getByText("Page body")).toBeInTheDocument();
    expect(hrefs("My record")[0]).toBe("/gaa/me");
    expect(screen.queryAllByRole("link", { name: "Staff" })).toHaveLength(0);
  });

  it("draws the plain frame, with no navigation, for an organisation that is not the person's", async () => {
    render(
      await OrganisationLayout({
        children: <p>No access to this organisation</p>,
        params: params("other"),
      })
    );

    const main = screen.getByRole("main");
    expect(
      within(main).getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("link", { name: "My record" })).toHaveLength(
      0
    );
    expect(loadMyPermissionKeys).not.toHaveBeenCalled();
  });

  it("draws the plain frame, and reads nothing, without a session", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );

    expect(screen.getByRole("main")).toContainElement(
      screen.getByText("Page body")
    );
    expect(loadMyOrganisations).not.toHaveBeenCalled();
    expect(loadMyPermissionKeys).not.toHaveBeenCalled();
  });

  it("defaults to light and offers no theme or layout controls", async () => {
    expect(HR_DEFAULTS.theme_mode).toBe("light");
    render(
      await OrganisationLayout({
        children: <p>Page body</p>,
        params: params("gaa"),
      })
    );
    expect(screen.queryByRole("button", { name: THEME_CONTROL })).toBeNull();
  });
});
