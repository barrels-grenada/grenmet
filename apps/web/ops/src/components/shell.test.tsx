import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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

const fieldMenu = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("@/lib/field-menu", () => ({
  fieldMenuSoon: fieldMenu,
  NO_FIELD_WORK: { inspections: false, work: false },
}));

const hasRequests = vi.hoisted(() => vi.fn().mockResolvedValue(false));
vi.mock("@/lib/menu", () => ({ hasRequests }));

import { opsNavigation, Shell } from "./shell";

const ids = (org?: string, safety = false, requests = false) =>
  opsNavigation(org, safety, undefined, requests).flatMap((g) =>
    g.items.map((i) => i.id)
  );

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
    expect(ids("gaa", false, true)).toEqual([...own, "requests"]);
    expect(ids("gaa", true)).toEqual([...own, "safety"]);
    expect(ids("gaa", true, true)).toEqual([...own, "requests", "safety"]);
    expect(ids(undefined, true, true)).toEqual(["organisations"]);
  });

  it.each([
    ["Inspections", "inspections"],
    ["Vehicles", "vehicles"],
    ["Keys", "keys"],
    ["Passes", "passes"],
    ["Tenants", "tenancies"],
    ["Budget", "budget"],
    ["Work orders", "work"],
  ])("shows %s only to a person who may read them", async (name, part) => {
    for (const may of [true, false]) {
      fieldMenu.mockResolvedValueOnce({ [part]: may });
      const { unmount } = render(
        await Shell({
          children: null,
          account: "a1",
          email: "a@b.test",
          org: "gaa",
          title: "Now",
        })
      );
      const links = screen.queryAllByRole("link", { name });
      expect(links.length > 0).toBe(may);
      unmount();
    }
  });

  it("draws the admin shell with its main, user and sign-out", async () => {
    fieldMenu.mockResolvedValueOnce({ inspections: false, work: false });
    render(
      await Shell({
        children: <p>Page</p>,
        account: "a1",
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
      await Shell({
        children: null,
        account: "a1",
        email: "a@b.c",
        org: "gaa",
        title: "T",
      })
    );
    const [home] = screen.getAllByRole("link", { name: "Ops home" });
    expect(home).toHaveTextContent("OOps");
    expect(home?.querySelector("img, svg")).toBeNull();
  });

  it.each(["Toggle Sidebar", "More"])(
    "closes the phone sidebar with Escape after opening it from %s",
    async (name) => {
      vi.stubGlobal("innerWidth", 390);
      try {
        const { unmount } = render(
          await Shell({
            children: null,
            account: "a1",
            email: "a@b.test",
            title: "Ops",
          })
        );
        try {
          const trigger = screen.getByRole("button", { name });
          trigger.focus();
          // jsdom does not perform the native click from Enter or move focus on Tab.
          fireEvent.click(trigger, { detail: 0 });
          const sidebar = screen.getByRole("dialog", { name: "Sidebar" });
          const link = within(sidebar).getByRole("link", {
            name: "Your organisations",
          });
          link.focus();
          expect(link).toHaveFocus();

          fireEvent.keyDown(link, { key: "Escape" });

          await waitFor(() => expect(sidebar).not.toBeInTheDocument());
        } finally {
          unmount();
        }
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it("keeps the wall screen free of chrome", async () => {
    render(
      await Shell({
        children: <p>Picture</p>,
        account: "a1",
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
      await Shell({
        account: "a1",
        children: <p>Picture</p>,
        email: "a@b.test",
        org: "gaa",
        title: "GAA, now",
        wall: true,
      })
    );
    await act(() => vi.advanceTimersByTimeAsync(59 * 60_000));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(screen.getByRole("dialog", { name: "Locked" })).toBeVisible();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});
