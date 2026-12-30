import { act, render, screen, within } from "@testing-library/react";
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

import { opsNavigation, Shell } from "./shell";

const ids = (org?: string, menu = { requests: false, safety: false }) =>
  opsNavigation(org, menu).flatMap((g) => g.items.map((i) => i.id));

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

  it("shows Requests and Safety only to a person who may read them", () => {
    const own = ids("gaa");
    expect(ids("gaa", { requests: true, safety: false })).toEqual([
      ...own,
      "requests",
    ]);
    const both = { requests: true, safety: true };
    expect(ids("gaa", both)).toEqual([...own, "requests", "safety"]);
    expect(ids(undefined, both)).toEqual(["organisations"]);
  });

  it("draws the admin shell with its main, user and sign-out", () => {
    render(
      <Shell
        account="a1"
        email="a@b.test"
        name="Ada"
        org="gaa"
        title="GAA, incidents"
      >
        <p>Page</p>
      </Shell>
    );
    const main = screen.getByRole("main");
    expect(within(main).getByText("Page")).toBeInTheDocument();
    expect(screen.getAllByText("GAA, incidents").length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("link", { name: "Incidents" }).length
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Ada").length).toBeGreaterThan(0);
  });

  it("keeps the wall screen free of chrome", () => {
    render(
      <Shell account="a1" email="a@b.test" org="gaa" title="GAA, now" wall>
        <p>Picture</p>
      </Shell>
    );
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByText("a@b.test")).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Picture")).toBeVisible();
  });

  it("covers the wall screen after an hour, also without a connection", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("no connection"))
    );
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true;
    };
    render(
      <Shell account="a1" email="a@b.test" org="gaa" title="GAA, now" wall>
        <p>Picture</p>
      </Shell>
    );
    await act(() => vi.advanceTimersByTimeAsync(59 * 60_000));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});
