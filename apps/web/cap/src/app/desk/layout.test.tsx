import { render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_PERMISSIONS, staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/components/desk/api-client", () => ({ DeskApiClient: () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/desk/new",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
// The async shell reads cookies; render the kit's synchronous frame instead.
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
vi.mock("@barrelsgd/theme/components/preferences-provider", () => {
  const state: Record<string, unknown> = {
    contentLayout: "centered",
    font: "inter",
    isSynced: false,
    navbarStyle: "sticky",
    resolvedThemeMode: "light",
    sidebarCollapsible: "icon",
    sidebarVariant: "inset",
    themeMode: "light",
    themePreset: "default",
  };
  return {
    PreferencesStoreProvider: ({ children }: { children: React.ReactNode }) =>
      children,
    usePreferencesStore: (selector: (s: Record<string, unknown>) => unknown) =>
      selector(state),
  };
});

import DeskLayout from "./layout";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    addEventListener: () => undefined,
    addListener: () => undefined,
    dispatchEvent: () => false,
    matches: false,
    media: query,
    onchange: null,
    removeEventListener: () => undefined,
    removeListener: () => undefined,
  })) as typeof window.matchMedia;
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("desk shell", () => {
  it("renders the desk menu in the shared admin sidebar, marking the current page", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    render(await DeskLayout({ children: <p>Page body</p> }));
    const board = screen.getAllByRole("link", { name: "Board" })[0];
    expect(board).toHaveAttribute("href", "/desk");
    const current = screen
      .getAllByRole("link", { current: "page" })
      .map((link) => link.textContent);
    expect(current.some((text) => text?.includes("New warning"))).toBe(true);
    expect(screen.getByText("Page body")).toBeInTheDocument();
  });

  it("filters the menu by the account's permissions", async () => {
    gate.getDeskGate.mockResolvedValue(
      staffGate({
        create: false,
        feedsManage: false,
        importAlert: false,
        settingsManage: false,
      })
    );
    render(await DeskLayout({ children: null }));
    expect(
      screen.getAllByRole("link", { name: "Audit" }).length
    ).toBeGreaterThan(0);
    for (const hidden of ["New warning", "Feeds", "Import", "Settings"]) {
      expect(screen.queryByRole("link", { name: hidden })).toBeNull();
    }
    expect(ALL_PERMISSIONS.create).toBe(true);
  });

  it("keeps the main landmark target for the skip link", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    render(await DeskLayout({ children: null }));
    expect(screen.getAllByRole("main")).toHaveLength(1);
    const target = document.getElementById("main-content");
    expect(target).not.toBeNull();
    expect(target?.closest("main") ?? target).toBe(screen.getByRole("main"));
  });

  it("shows the signed-in person in the sidebar user menu", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    const { container } = render(await DeskLayout({ children: null }));
    expect(screen.getByText("forecaster@example.test")).toBeInTheDocument();
    // Sign out sits in this menu, which stays closed until opened.
    expect(within(container).getByText("Forecaster")).toBeInTheDocument();
  });

  it("shows no menu when the account is signed in but not staff", async () => {
    gate.getDeskGate.mockResolvedValue({
      email: "a@example.test",
      status: "refused",
    });
    render(await DeskLayout({ children: null }));
    expect(screen.queryByRole("link", { name: "Board" })).toBeNull();
    expect(screen.getAllByText("a@example.test").length).toBeGreaterThan(0);
  });

  it("renders a bare frame, no menu or sign-out, when signed out", async () => {
    gate.getDeskGate.mockResolvedValue({ status: "signed-out" });
    render(await DeskLayout({ children: <p>Sign in</p> }));
    expect(screen.queryByRole("link", { name: "Board" })).toBeNull();
    expect(screen.queryByText("Forecaster")).toBeNull();
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });
});
