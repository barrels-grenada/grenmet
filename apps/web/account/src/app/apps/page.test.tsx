// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const listAccountApps = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/account-apps", () => ({ listAccountApps }));
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie: vi.fn().mockResolvedValue("account-session"),
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
// This host's own addresses: Events is set here, Docs is left to the catalogue.
vi.mock("@/lib/account-app-urls", () => ({
  accountAppUrls: () => ({ account: "/", events: "https://events.test" }),
}));
vi.mock("./actions", () => ({
  joinAppFromAccount: vi.fn(),
  leaveAppFromAccount: vi.fn(),
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));

import AppsPage from "./page";

const JOINED_PREFIX = /^Joined \d/u;
const JOINED_DATE = /Joined \d/u;
const LEAVE_NOTE =
  "Leaving ends your sessions in this app. You can join again any time.";
const JOIN_NOTE = "Join to ask for access. An administrator approves it.";
const ADMIN_NOTE = "Access is given by an administrator.";

const EVENTS_JOINED = {
  key: "events",
  label: "Barrels Events",
  joined: true,
  can_join: true,
  pending: false,
  can_leave: true,
};
const DOCS_NOT_JOINED = {
  key: "docs",
  label: "Barrels Docs",
  joined: false,
  can_join: true,
  pending: false,
  can_leave: true,
};

// jsdom may not implement the modal methods; the browser does the real work
// (focus trap, Escape, focus return), so the tests only need "is it open".
beforeAll(() => {
  const proto = HTMLDialogElement.prototype;
  if (typeof proto.showModal !== "function") {
    proto.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
  }
});

async function show(params: Record<string, string> = {}) {
  render(await AppsPage({ searchParams: Promise.resolve(params) }));
}

/** The list of a shelf, or null when the shelf shows its empty line. */
function shelfList(title: string): HTMLElement | null {
  return within(screen.getByRole("region", { name: title })).queryByRole(
    "list"
  );
}

/** The sheet of the app with this name, open or not. */
function sheet(name: string): HTMLElement {
  // Found by its label, not by role: a closed dialog has no role to query, and
  // jsdom does not lay an open one out, so queries inside pass `hidden`.
  const found = document.querySelector<HTMLElement>(
    `dialog[aria-label="${name}"]`
  );
  if (!found) {
    throw new Error(`No sheet named ${name}`);
  }
  return found;
}

/** A control of a sheet by its label (jsdom gives a hidden one no name). */
function sheetControl(name: string, selector: string, text: string) {
  const found = Array.from(
    sheet(name).querySelectorAll<HTMLElement>(selector)
  ).find((control) => control.getAttribute("aria-label") === text);
  if (!found) {
    throw new Error(`No "${text}" in the ${name} sheet`);
  }
  return found;
}

function sheetButtons(name: string): string[] {
  return within(sheet(name))
    .queryAllByRole("button", { hidden: true })
    .map(
      (button) => button.getAttribute("aria-label") ?? button.textContent ?? ""
    );
}

afterEach(() => vi.clearAllMocks());

describe("/apps", () => {
  it("opens a joined app from its tile and keeps Leave in its sheet", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED]);
    await show();
    const yours = shelfList("Your apps");
    expect(yours).not.toBeNull();
    const tile = within(yours as HTMLElement).getByRole("link", {
      name: "Events, joined, opens the app",
    });
    // The host's own address wins over the catalogue's production one.
    expect(tile.getAttribute("href")).toBe("https://events.test");

    const more = within(yours as HTMLElement).getByRole("link", {
      name: "Events: details and options",
    });
    expect(sheet("Events")).not.toHaveAttribute("open");
    fireEvent.click(more);
    expect(sheet("Events")).toHaveAttribute("open");

    const inside = within(sheet("Events"));
    expect(inside.getByText("Joined")).toBeTruthy();
    expect(
      inside.getByText("Listings, tickets, organiser console")
    ).toBeTruthy();
    expect(inside.getByText(LEAVE_NOTE)).toBeTruthy();
    expect(
      sheetControl("Events", "a", "Open Events").getAttribute("href")
    ).toBe("https://events.test");
    expect(sheetButtons("Events")).toEqual(["Leave Events", "Close"]);
    const leave = sheetControl("Events", "button", "Leave Events");
    expect(
      leave.closest("form")?.querySelector<HTMLInputElement>('[name="app"]')
        ?.value
    ).toBe("events");
  });

  it("uses the catalogue address when this host has none", async () => {
    listAccountApps.mockResolvedValue([{ ...DOCS_NOT_JOINED, joined: true }]);
    await show();
    expect(
      screen
        .getByRole("link", { name: "Docs, joined, opens the app" })
        .getAttribute("href")
    ).toBe("https://docs.barrels.gd");
  });

  it("puts an app that is not joined under More apps with Join in its sheet", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED, DOCS_NOT_JOINED]);
    await show();
    const more = shelfList("More apps");
    expect(more).not.toBeNull();
    // Not joined: nothing in the shelf leads to the app itself.
    expect(
      (more as HTMLElement).querySelector('a[href^="https://docs"]')
    ).toBeNull();
    const tile = within(more as HTMLElement).getByRole("link", {
      name: "Docs, not joined, shows details",
    });
    fireEvent.click(tile);
    expect(sheet("Docs")).toHaveAttribute("open");

    const inside = within(sheet("Docs"));
    expect(inside.getByText("Not joined")).toBeTruthy();
    expect(inside.getByText(JOIN_NOTE)).toBeTruthy();
    expect(inside.queryByText(LEAVE_NOTE)).toBeNull();
    // Not joined: no way to open it from here, even though its address is known.
    expect(sheet("Docs").querySelector("a")).toBeNull();
    expect(sheetButtons("Docs")).toEqual(["Join Docs", "Close"]);
    const join = sheetControl("Docs", "button", "Join Docs");
    expect(
      join.closest("form")?.querySelector<HTMLInputElement>('[name="app"]')
        ?.value
    ).toBe("docs");
    // Each shelf holds only its own apps.
    expect(
      within(shelfList("Your apps") as HTMLElement).getAllByRole("listitem")
    ).toHaveLength(1);
    expect(within(more as HTMLElement).getAllByRole("listitem")).toHaveLength(
      1
    );
  });

  it("says a pending request is waiting and offers no Join", async () => {
    listAccountApps.mockResolvedValue([
      {
        key: "gaa-admin",
        label: "GMS Admin",
        joined: false,
        can_join: true,
        pending: true,
        can_leave: false,
      },
    ]);
    await show();
    const tile = within(shelfList("More apps") as HTMLElement).getByRole(
      "link",
      { name: "GMS Admin, waiting for approval, shows details" }
    );
    // The state is in words on the tile too, not only in its colour.
    expect(tile.textContent).toContain("Waiting");
    const inside = within(sheet("GMS Admin"));
    expect(inside.getByText("Waiting for approval")).toBeTruthy();
    expect(
      inside.getByText(
        "Your request is waiting for an administrator to approve it."
      )
    ).toBeTruthy();
    expect(sheetButtons("GMS Admin")).toEqual(["Close"]);
  });

  it("offers no Join or Leave for apps granted by an administrator", async () => {
    listAccountApps.mockResolvedValue([
      {
        key: "cms",
        label: "GMS content",
        joined: false,
        can_join: false,
        pending: false,
        can_leave: false,
      },
      {
        key: "gaa-admin",
        label: "GMS Admin",
        joined: true,
        can_join: true,
        pending: false,
        can_leave: false,
      },
    ]);
    await show();
    const notJoined = within(shelfList("More apps") as HTMLElement).getByRole(
      "link",
      { name: "GMS content, given by an administrator, shows details" }
    );
    expect(notJoined.textContent).toContain("Admin only");
    // Joined, but its address is not known here: the tile opens the sheet.
    expect(
      within(shelfList("Your apps") as HTMLElement).getByRole("link", {
        name: "GMS Admin, joined, shows details",
      })
    ).toBeTruthy();
    for (const name of ["GMS content", "GMS Admin"]) {
      expect(within(sheet(name)).getByText(ADMIN_NOTE)).toBeTruthy();
      expect(sheetButtons(name)).toEqual(["Close"]);
    }
  });

  it("gives an app the catalogue does not know a neutral tile with its label", async () => {
    listAccountApps.mockResolvedValue([
      {
        key: "zz-unlisted",
        label: "Unlisted Tool",
        joined: true,
        can_join: true,
        pending: false,
        can_leave: true,
      },
    ]);
    await show();
    const yours = shelfList("Your apps") as HTMLElement;
    // No address is known, so the only link is to its own details.
    expect(
      within(yours)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"))
    ).toEqual(["/apps?app=zz-unlisted#app-details"]);
    const tile = within(yours).getByRole("link", {
      name: "Unlisted Tool, joined, shows details",
    });
    const logo = tile.querySelector('[aria-hidden="true"]');
    expect(logo?.textContent).toBe("U");
    expect(logo?.className).toContain("bg-muted");
    expect(logo?.querySelector("svg")).toBeNull();
    fireEvent.click(tile);
    expect(sheet("Unlisted Tool")).toHaveAttribute("open");
    expect(sheetButtons("Unlisted Tool")).toEqual([
      "Leave Unlisted Tool",
      "Close",
    ]);
  });

  it("shows an app's details in the page itself for ?app=, with no script", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED, DOCS_NOT_JOINED]);
    await show({ app: "docs" });
    // The tile is a real link to this view, so it works before hydration.
    expect(
      screen
        .getByRole("link", { name: "Docs, not joined, shows details" })
        .getAttribute("href")
    ).toBe("/apps?app=docs#app-details");
    const panel = screen.getByRole("region", { name: "Docs details" });
    expect(panel.id).toBe("app-details");
    expect(within(panel).getByText(JOIN_NOTE)).toBeTruthy();
    const join = within(panel).getByRole("button", { name: "Join Docs" });
    expect(
      join.closest("form")?.querySelector<HTMLInputElement>('[name="app"]')
        ?.value
    ).toBe("docs");
    expect(
      within(panel).getByRole("link", { name: "Close" }).getAttribute("href")
    ).toBe("/apps");

    document.body.innerHTML = "";
    await show({ app: "events" });
    const joined = screen.getByRole("region", { name: "Events details" });
    expect(within(joined).getByText(LEAVE_NOTE)).toBeTruthy();
    expect(
      within(joined).getByRole("button", { name: "Leave Events" })
    ).toBeTruthy();
  });

  it("shows no details for an app the person is not offered", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED]);
    await show({ app: "<script>alert(1)</script>" });
    expect(document.getElementById("app-details")).toBeNull();
    document.body.innerHTML = "";
    await show({ app: "docs" });
    expect(document.getElementById("app-details")).toBeNull();
  });

  it("shows no details when ?app= is given more than once", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED, DOCS_NOT_JOINED]);
    render(
      await AppsPage({
        searchParams: Promise.resolve({ app: ["docs", "events"] }),
      })
    );
    expect(document.getElementById("app-details")).toBeNull();
  });

  it("leaves a modifier-click to the browser, so a new tab gets the page", async () => {
    listAccountApps.mockResolvedValue([DOCS_NOT_JOINED]);
    await show();
    const tile = screen.getByRole("link", {
      name: "Docs, not joined, shows details",
    });
    for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
      // `fireEvent` returns false only when the click was prevented.
      expect(fireEvent.click(tile, { [modifier]: true })).toBe(true);
      expect(sheet("Docs")).not.toHaveAttribute("open");
    }
    expect(fireEvent.click(tile)).toBe(false);
    expect(sheet("Docs")).toHaveAttribute("open");
  });

  it("follows the link when the sheet cannot open", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED, DOCS_NOT_JOINED]);
    await show();
    // A browser without modal dialogs.
    Object.defineProperty(sheet("Docs"), "showModal", { value: undefined });
    expect(
      fireEvent.click(
        screen.getByRole("link", { name: "Docs, not joined, shows details" })
      )
    ).toBe(true);
    expect(sheet("Docs")).not.toHaveAttribute("open");
    // One that has them but refuses.
    Object.defineProperty(sheet("Events"), "showModal", {
      value: () => {
        throw new Error("refused");
      },
    });
    expect(
      fireEvent.click(
        screen.getByRole("link", { name: "Events: details and options" })
      )
    ).toBe(true);
    expect(sheet("Events")).not.toHaveAttribute("open");
  });

  it("draws both shelves with a line each when there are no apps", async () => {
    listAccountApps.mockResolvedValue([]);
    await show();
    expect(screen.getByRole("heading", { name: "Your apps" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "More apps" })).toBeTruthy();
    expect(shelfList("Your apps")).toBeNull();
    expect(shelfList("More apps")).toBeNull();
    expect(
      screen.getByText(
        "You have not joined an app yet. Pick one under More apps."
      )
    ).toBeTruthy();
    expect(
      screen.getByText("There are no more apps to join just now.")
    ).toBeTruthy();
    // The store is always one tap away, even with nothing left to join.
    expect(
      screen.getByRole("link", { name: "See every Barrels app at barrels.gd" })
    ).toHaveAttribute("href", "https://barrels.gd");
  });

  it("keeps the empty shelf when only the other one has apps", async () => {
    listAccountApps.mockResolvedValue([EVENTS_JOINED]);
    await show();
    expect(shelfList("Your apps")).not.toBeNull();
    expect(shelfList("More apps")).toBeNull();
    expect(
      screen.getByText("There are no more apps to join just now.")
    ).toBeTruthy();

    document.body.innerHTML = "";
    listAccountApps.mockResolvedValue([DOCS_NOT_JOINED]);
    await show();
    expect(shelfList("Your apps")).toBeNull();
    expect(shelfList("More apps")).not.toBeNull();
  });

  it("shows a fixed message for a known notice and ignores anything else", async () => {
    listAccountApps.mockResolvedValue([]);
    await show({ notice: "left" });
    expect(screen.getByRole("status").textContent).toContain(
      "You left the app"
    );
    document.body.innerHTML = "";
    await show({ notice: "<script>alert(1)</script>" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows when and how each app was joined, in Grenada time", async () => {
    const base = {
      joined: true,
      can_join: true,
      pending: false,
      can_leave: true,
    };
    listAccountApps.mockResolvedValue([
      {
        ...base,
        key: "zz-a",
        label: "A",
        connected_at: "2026-12-02T02:00:00Z",
        source: "sign_in",
      },
      {
        ...base,
        key: "zz-b",
        label: "B",
        connected_at: "2026-11-05T12:00:00Z",
        source: "store",
      },
      {
        ...base,
        key: "zz-c",
        label: "C",
        connected_at: "2026-11-05T12:00:00Z",
        source: "invite",
      },
      {
        ...base,
        key: "zz-d",
        label: "D",
        connected_at: "2026-11-05T12:00:00Z",
        source: "account",
      },
      {
        ...base,
        key: "zz-e",
        label: "E",
        connected_at: "2026-11-05T12:00:00Z",
        source: "backfill",
      },
      { ...base, key: "zz-f", label: "F", connected_at: null, source: null },
    ]);
    await show();
    const text = (name: string) => sheet(name).textContent ?? "";
    // 02:00 UTC on 2 December is still 1 December in Grenada (UTC-4).
    expect(text("A")).toContain("Joined 1 December 2026 when you signed in");
    expect(text("B")).toContain("Joined 5 November 2026 from the store");
    expect(text("C")).toContain("Joined 5 November 2026 by invitation");
    expect(text("D")).toContain("Joined 5 November 2026 from your account");
    expect(within(sheet("E")).getByText(JOINED_PREFIX).textContent).toBe(
      "Joined 5 November 2026"
    );
    expect(text("F")).not.toMatch(JOINED_DATE);
  });
});
