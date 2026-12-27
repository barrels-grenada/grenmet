import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/gaa/incidents/1",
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

const fieldMenu = vi.hoisted(() => vi.fn());
vi.mock("@/lib/field-menu", () => ({
  fieldMenuSoon: fieldMenu,
  NO_FIELD_WORK: { inspections: false, work: false },
}));

import { opsNavigation, Shell } from "./shell";

const ids = (org?: string, safety?: boolean) =>
  opsNavigation(org, safety).flatMap((g) => g.items.map((i) => i.id));

describe("ops shell", () => {
  it("offers only the organisation list before an organisation is chosen", () => {
    expect(ids()).toEqual(["organisations"]);
  });

  it("offers the views for an organisation, never the list", () => {
    expect(ids("gaa")).toEqual([
      "now",
      "incidents",
      "log",
      "actions",
      "daily",
      "projects",
    ]);
  });

  it("shows Safety only to a person who may read it", () => {
    expect(ids("gaa", true)).toEqual([...ids("gaa"), "safety"]);
    expect(ids(undefined, true)).toEqual(["organisations"]);
  });

  it("shows Inspections and Work orders only to a person who may read them", async () => {
    for (const inspections of [true, false]) {
      fieldMenu.mockResolvedValueOnce({ inspections, work: !inspections });
      const { unmount } = render(
        await Shell({
          children: null,
          email: "a@b.test",
          org: "gaa",
          title: "Now",
        })
      );
      const links = screen.queryAllByRole("link", { name: "Inspections" });
      expect(links.length > 0).toBe(inspections);
      const work = screen.queryAllByRole("link", { name: "Work orders" });
      expect(work.length > 0).toBe(!inspections);
      unmount();
    }
  });

  it("draws the admin shell with its main, user and sign-out", async () => {
    fieldMenu.mockResolvedValueOnce({ inspections: false, work: false });
    render(
      await Shell({
        children: <p>Page</p>,
        email: "a@b.test",
        name: "Ada",
        org: "gaa",
        title: "GAA, incidents",
      })
    );
    const main = screen.getByRole("main");
    expect(within(main).getByText("Page")).toBeInTheDocument();
    expect(screen.getAllByText("GAA, incidents").length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("link", { name: "Incidents" }).length
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Ada").length).toBeGreaterThan(0);
  });

  it("shows a mark that belongs to no organisation", async () => {
    render(
      await Shell({ children: null, email: "a@b.c", org: "gaa", title: "T" })
    );
    const [home] = screen.getAllByRole("link", { name: "Ops home" });
    expect(home).toHaveTextContent("OOps");
    expect(home?.querySelector("img, svg")).toBeNull();
  });

  it("keeps the wall screen free of chrome", async () => {
    render(
      await Shell({
        children: <p>Picture</p>,
        email: "a@b.test",
        org: "gaa",
        title: "GAA, now",
        wall: true,
      })
    );
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByText("a@b.test")).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Picture")).toBeVisible();
  });
});
