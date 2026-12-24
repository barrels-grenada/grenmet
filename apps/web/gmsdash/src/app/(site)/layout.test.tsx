import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listMyOrganisations } from "@/lib/api";

vi.mock("@/lib/api", () => ({ listMyOrganisations: vi.fn() }));
const session = vi.hoisted(() => ({
  value: null as { accessToken: string; email: string; name: string } | null,
}));
vi.mock("@/lib/session", () => ({ getSession: async () => session.value }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/meteogram",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@barrelsgd/theme/components/preferences-provider", () => {
  const state: Record<string, unknown> = {
    isSynced: false,
    sidebarCollapsible: "icon",
    sidebarVariant: "inset",
    themeMode: "light",
    resolvedThemeMode: "light",
    themePreset: "default",
    font: "inter",
    contentLayout: "centered",
    navbarStyle: "sticky",
  };
  return {
    PreferencesStoreProvider: ({ children }: { children: React.ReactNode }) =>
      children,
    usePreferencesStore: (selector: (s: Record<string, unknown>) => unknown) =>
      selector(state),
  };
});
// AdminShell is an async Server Component (it reads cookies): render the
// kit's own frame with fixed values instead.
vi.mock("@barrelsgd/admin-kit/components/admin-shell", async () => {
  const { AdminShellFrame } = await import(
    "@barrelsgd/admin-kit/components/admin-shell-frame"
  );
  return {
    AdminShell: (props: Parameters<typeof AdminShellFrame>[0]) => (
      <AdminShellFrame
        {...props}
        collapsible="icon"
        defaultOpen
        variant="inset"
      />
    ),
  };
});

import SiteLayout from "./layout";

const NOT_OFFICIAL = /not an official forecast/u;
const SKIP_LINK = /skip to content/iu;
const MEMBER = { accessToken: "token", email: "a@b.test", name: "Member" };
const ORG = {
  id: "org-1",
  name: "Example",
  role: "member",
  request_status: null,
  entitled: false,
};

describe("site layout", () => {
  beforeEach(() => {
    session.value = null;
    vi.mocked(listMyOrganisations).mockReset();
  });

  it("limits basic navigation to Overview and Access", async () => {
    session.value = MEMBER;
    vi.mocked(listMyOrganisations).mockResolvedValue([ORG]);
    render(await SiteLayout({ children: <p>Forecast</p> }));
    for (const name of ["Overview", "Access"]) {
      expect(screen.getAllByRole("link", { name }).length).toBeGreaterThan(0);
    }
    for (const name of ["TAFs", "Meteogram"]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
    expect(screen.queryByText(NOT_OFFICIAL)).toBeNull();
  });

  it("draws the admin shell for a signed-in person, with the pages as links", async () => {
    vi.mocked(listMyOrganisations).mockResolvedValue([
      ORG,
      { ...ORG, id: "org-2", entitled: true },
    ]);
    session.value = MEMBER;
    render(await SiteLayout({ children: <p>Page</p> }));
    expect(within(screen.getByRole("main")).getByText("Page")).toBeVisible();
    for (const name of ["Overview", "TAFs", "Meteogram", "Access"]) {
      expect(screen.getAllByRole("link", { name }).length).toBeGreaterThan(0);
    }
    expect(
      screen.getAllByRole("link", { current: "page" })[0]
    ).toHaveTextContent("Meteogram");
    expect(screen.getAllByText(MEMBER.name).length).toBeGreaterThan(0);
    expect(screen.getByText(NOT_OFFICIAL)).toBeInTheDocument();
  });

  it("keeps the plain header, with a sign-in link and no sidebar, when signed out", async () => {
    render(await SiteLayout({ children: <p>Explainer</p> }));
    expect(listMyOrganisations).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/auth/start"
    );
    expect(screen.queryByRole("link", { name: "TAFs" })).toBeNull();
    expect(screen.getAllByText(SKIP_LINK)).toHaveLength(1);
    expect(screen.getByText(NOT_OFFICIAL)).toBeInTheDocument();
  });
});
