import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  value: null as { email: string; name: string } | null,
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

describe("site layout", () => {
  beforeEach(() => {
    session.value = null;
  });

  it("draws the admin shell for a signed-in person, with the pages as links", async () => {
    session.value = { email: "a@b.test", name: "Ada" };
    render(await SiteLayout({ children: <p>Page</p> }));
    expect(within(screen.getByRole("main")).getByText("Page")).toBeVisible();
    for (const name of ["Overview", "TAFs", "Meteogram", "Access"]) {
      expect(screen.getAllByRole("link", { name }).length).toBeGreaterThan(0);
    }
    expect(
      screen.getAllByRole("link", { current: "page" })[0]
    ).toHaveTextContent("Meteogram");
    expect(screen.getAllByText("Ada").length).toBeGreaterThan(0);
    expect(screen.getByText(NOT_OFFICIAL)).toBeInTheDocument();
  });

  it("keeps the plain header, with a sign-in link and no sidebar, when signed out", async () => {
    render(await SiteLayout({ children: <p>Explainer</p> }));
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/auth/start"
    );
    expect(screen.queryByRole("link", { name: "TAFs" })).toBeNull();
    expect(screen.getAllByText(SKIP_LINK)).toHaveLength(1);
    expect(screen.getByText(NOT_OFFICIAL)).toBeInTheDocument();
  });
});
