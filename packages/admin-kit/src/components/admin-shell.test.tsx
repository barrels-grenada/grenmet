import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NAVIGATION, USER } from "../test/fixtures";
import { mockPreferences, navigationState, push } from "../test/mocks";
import { AdminShellFrame } from "./admin-shell-frame";

const RE_0 = /Search/u;
const RE_1 = /Current theme/u;
const RE_2 = /Agenda/u;
const RE_3 = /Account menu/u;

vi.mock("next/navigation", () => ({
  usePathname: () => navigationState.pathname,
  useRouter: () => ({ push }),
}));
vi.mock("@barrelsgd/theme/components/preferences-provider", () =>
  mockPreferences()
);
vi.mock("@barrelsgd/theme/lib/preferences-storage", () => ({
  persistPreference: vi.fn(() => Promise.resolve()),
}));
const cookieValues: Record<string, string> = {};
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (key: string) =>
        key in cookieValues ? { value: cookieValues[key] } : undefined,
    }),
}));
vi.mock("@barrelsgd/theme/lib/server-actions", () => ({
  getPreference: (
    _key: string,
    _allowed: readonly string[],
    fallback: string
  ) => Promise.resolve(fallback),
}));

const BRAND = {
  href: "/",
  logo: <span data-testid="logo">logo</span>,
  name: "Studio",
};

function renderShell(
  extra: Partial<Parameters<typeof AdminShellFrame>[0]> = {}
) {
  return render(
    <AdminShellFrame
      brand={BRAND}
      collapsible="icon"
      defaultOpen
      navigation={NAVIGATION}
      user={{ user: USER, signOut: { action: "/auth/logout" } }}
      variant="inset"
      {...extra}
    >
      <h1>Page body</h1>
    </AdminShellFrame>
  );
}

beforeEach(() => {
  navigationState.pathname = "/agenda";
  push.mockClear();
  window.innerWidth = 1024;
});

describe("who is signed in", () => {
  const staffSignIn = {
    account: "a1",
    signOut: { action: "/auth/logout" },
  };

  it("shows the name with Not you?, and asks before it signs the person out", async () => {
    renderShell({ staffSignIn });
    const button = within(screen.getByRole("banner")).getByRole("button", {
      name: `Signed in as ${USER.name} Not you?`,
    });
    await userEvent.click(button);
    const dialog = screen.getByRole("dialog", {
      name: `Signed in as ${USER.name}`,
    });
    // An API from before one sign-in for all staff apps ends this app only.
    expect(dialog).toHaveTextContent(
      "That can end the other staff apps on this computer too"
    );
    const signOut = within(dialog).getByRole("button", {
      name: "Sign out here",
    });
    expect(signOut.closest("form")).toHaveAttribute("action", "/auth/logout");
    expect(signOut.closest("form")).toHaveAttribute("method", "post");
    // Another account can be signed in by the time it is pressed.
    expect(signOut.closest("form")).toHaveFormValues({ account: "a1" });
  });

  it("names the account in the sign-out of the sidebar too", async () => {
    renderShell({ staffSignIn });
    await userEvent.click(
      screen.getByRole("button", { name: new RegExp(USER.email, "u") })
    );
    const item = await screen.findByRole("menuitem", { name: "Sign out" });
    expect(item.closest("form")).toHaveFormValues({ account: "a1" });
  });

  it("is left out of an app that does not ask for it", () => {
    renderShell();
    expect(screen.queryByText("Not you?")).toBeNull();
  });
});

describe("AdminShellFrame", () => {
  it("makes the skip link the first focusable element, aimed at the content", async () => {
    renderShell();
    await userEvent.tab();
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute("href", "#main-content");
    const main = document.getElementById("main-content");
    expect(main).toHaveTextContent("Page body");
    expect(main).toHaveAttribute("tabindex", "-1");
  });

  it("renders the brand, the user and the slots", () => {
    renderShell({
      breadcrumb: <span>Crumb</span>,
      notifications: <button type="button">Bell</button>,
    });
    expect(screen.getByRole("link", { name: "Studio home" })).toHaveAttribute(
      "href",
      "/"
    );
    expect(screen.getByTestId("logo")).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("Crumb")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bell" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RE_0 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RE_1 })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Layout preferences" })
    ).toBeInTheDocument();
  });

  it("turns search, the theme switcher and layout controls off", () => {
    renderShell({ layoutControls: false, search: false, themeSwitcher: false });
    expect(screen.queryByRole("button", { name: RE_0 })).toBeNull();
    expect(screen.queryByRole("button", { name: RE_1 })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Layout preferences" })
    ).toBeNull();
  });

  it("marks the current page with aria-current in the sidebar", () => {
    renderShell({ tabBar: false });
    const link = screen.getByRole("link", { name: RE_2 });
    expect(link).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Home" })).not.toHaveAttribute(
      "aria-current"
    );
  });

  it("shows badges, with a written label for counts", () => {
    renderShell({ tabBar: false });
    expect(screen.getByText("new")).toBeInTheDocument();
    expect(screen.getByText("3 waiting to be confirmed")).toHaveClass(
      "sr-only"
    );
  });

  it("opens the parent of the current sub-item and marks it", () => {
    navigationState.pathname = "/settings/billing";
    renderShell({ tabBar: false });
    const billing = screen.getByRole("link", { name: "Billing" });
    expect(billing).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "General" })).not.toHaveAttribute(
      "aria-current"
    );
  });

  it("shows the phone tab bar for flagged items only, and not when switched off", () => {
    const { unmount } = renderShell();
    expect(
      screen.getByRole("navigation", { name: "Main" })
    ).toBeInTheDocument();
    unmount();
    renderShell({ tabBar: false });
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("has no tab bar when no item is flagged", () => {
    renderShell({
      navigation: [{ id: "g", items: [{ id: "a", title: "A", url: "/a" }] }],
    });
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("offers a sign-out that posts to the app's URL", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: RE_3 }));
    const item = await screen.findByRole("menuitem", { name: "Sign out" });
    expect(item.closest("form")).toHaveAttribute("action", "/auth/logout");
  });
});

describe("touch targets", () => {
  it("grows to 44 px on coarse pointers and stays dense with a mouse", () => {
    renderShell({ tabBar: false });
    expect(screen.getByRole("link", { name: "Home" }).className).toContain(
      "pointer-coarse:h-11"
    );
    expect(screen.getByRole("button", { name: RE_0 }).className).toContain(
      "pointer-coarse:min-h-11"
    );
    expect(
      screen.getByRole("button", { name: "Toggle Sidebar" }).className
    ).toContain("pointer-coarse:size-11");
  });
});

describe("phone menu", () => {
  const openers = ["Toggle Sidebar", "More"];

  it.each(
    openers.flatMap(
      (name) =>
        [
          [name, true],
          [name, false],
        ] as const
    )
  )(
    "%s restores focus after Escape (opener focused: %s)",
    async (name, focusOpener) => {
      window.innerWidth = 390;
      renderShell();
      const opener = screen.getByRole("button", { name });
      const skipLink = screen.getByRole("link", { name: "Skip to content" });
      const focused = focusOpener ? opener : skipLink;
      focused.focus();
      expect(focused).toHaveFocus();
      fireEvent.click(opener);

      const sheet = await screen.findByRole("dialog", { name: "Sidebar" });
      const reports = within(sheet).getByRole("link", { name: "Reports" });
      reports.focus();
      expect(reports).toHaveFocus();
      const account = within(sheet).getByRole("button", { name: RE_3 });
      const user = userEvent.setup();
      await user.click(account);
      const menu = await screen.findByRole("menu");
      await waitFor(() =>
        expect(menu.contains(document.activeElement)).toBe(true)
      );

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(sheet).toBeInTheDocument();
      await waitFor(() => expect(account).toHaveFocus());

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
      await waitFor(() => expect(opener).toHaveFocus());
    }
  );

  it("has a named, touch-sized Close button that returns focus to the opener", async () => {
    window.innerWidth = 390;
    renderShell();
    const opener = screen.getByRole("button", { name: "More" });
    fireEvent.click(opener);

    const sheet = await screen.findByRole("dialog", { name: "Sidebar" });
    const close = within(sheet).getByRole("button", { name: "Close" });
    expect(close).toHaveClass("size-11");
    await userEvent.click(close);

    expect(screen.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe("phone menu links", () => {
  it("close it, also when a page with unsaved text takes the press", async () => {
    window.innerWidth = 390;
    renderShell();
    const take = (event: Event) => {
      event.stopPropagation();
      event.preventDefault();
    };
    try {
      fireEvent.click(screen.getByRole("button", { name: "More" }));
      const sheet = await screen.findByRole("dialog", { name: "Sidebar" });
      window.addEventListener("click", take, true);
      fireEvent.click(within(sheet).getByRole("link", { name: "Reports" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Sidebar" })).toBeNull()
      );
    } finally {
      window.removeEventListener("click", take, true);
    }
  });
});

describe("detail pages", () => {
  it("keeps the owning item current in the sidebar", () => {
    navigationState.pathname = "/agenda/bookings/9";
    renderShell({
      tabBar: false,
      navigation: [
        {
          id: "g",
          items: [
            {
              activePrefixes: ["/agenda/bookings"],
              id: "agenda",
              title: "Agenda",
              url: "/agenda",
            },
            { id: "people", title: "People", url: "/people" },
          ],
        },
      ],
    });
    expect(screen.getByRole("link", { name: "Agenda" })).toHaveAttribute(
      "aria-current",
      "page"
    );
  });
});

describe("disabled items and clearance", () => {
  it("renders a disabled item without a link", () => {
    renderShell({
      tabBar: false,
      navigation: [
        {
          id: "g",
          items: [
            { disabled: true, id: "soon", title: "Payroll", url: "/payroll" },
          ],
        },
      ],
    });
    expect(screen.queryByRole("link", { name: "Payroll" })).toBeNull();
    expect(screen.getByRole("button", { name: "Payroll" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("reserves the safe area and tab height only with phone tabs", () => {
    const clearance = "max-md:pb-[calc(5rem+env(safe-area-inset-bottom))]";
    const { unmount } = renderShell();
    expect(document.getElementById("main-content")).toHaveClass(clearance);
    unmount();
    renderShell({ tabBar: false });
    expect(document.getElementById("main-content")).not.toHaveClass(clearance);
  });
});

describe("AdminShell (server part)", () => {
  it("reads the saved sidebar state and renders the frame", async () => {
    const { AdminShell } = await import("./admin-shell");
    cookieValues.sidebar_state = "false";
    const element = await AdminShell({
      brand: BRAND,
      children: <p>Inside</p>,
      navigation: NAVIGATION,
      user: { user: USER, signOut: { action: "/auth/logout" } },
    });
    expect(element.props.defaultOpen).toBe(false);
    expect(element.props.variant).toBe("inset");
    expect(element.props.collapsible).toBe("icon");
    render(element);
    expect(within(document.body).getByText("Inside")).toBeInTheDocument();
    cookieValues.sidebar_state = "";
  });
});
