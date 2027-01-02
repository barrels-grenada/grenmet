import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellEvent } from "@/lib/dash-navigation";
import { DashShell } from "./dash-shell";

const RE_ORDERS = /Orders/u;
const RE_ATTENDEES = /Attendees/u;
const RE_DOOR_BOX_OFFICE = /Door & box office/u;
const RE_FINANCE = /Finance/u;
const RE_TICKETS_CAPACITY = /Tickets & capacity/u;
const RE_SETTINGS = /^Settings$/u;
const RE_THEME = /theme/iu;
const RE_LAYOUT = /layout/iu;
const RE_NOTIFICATIONS = /notifications/iu;
const RE_ACCOUNT_MENU = /Account menu for/u;

const rememberEventChoice = vi.fn();
const reportError = vi.fn();

/** A server action always returns a promise; the mock must too. */
function resolvedAction() {
  rememberEventChoice.mockReset();
  rememberEventChoice.mockResolvedValue(undefined);
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  usePathname: () => "/dash",
}));
vi.mock("@/data/actions", () => ({
  switchOrganiser: () => undefined,
  rememberEventChoice: (...args: unknown[]) => rememberEventChoice(...args),
}));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));

const VIEWER = "Ada Byron";
const ticketed: ShellEvent = {
  id: "evt-1",
  ticketed: true,
  title: "Harbour Fete",
};
const free: ShellEvent = { id: "evt-2", ticketed: false, title: "Open Mic" };
const organisers = [
  { slug: "alpha", name: "Alpha", organisationId: "org_a" },
  { slug: "beta", name: "Beta", organisationId: null },
];

function shell(
  props: Partial<Parameters<typeof DashShell>[0]> = {}
): ReturnType<typeof render> {
  return render(
    <DashShell
      currentOrganiser="alpha"
      eventName="Feel Free Promotions"
      viewerAccount="ada"
      viewerName={VIEWER}
      {...props}
    >
      <p>content</p>
    </DashShell>
  );
}

/** The sidebar (the shell's only other navigation is the phone tab bar). */
function sidebar() {
  const aside = document.querySelector<HTMLElement>('[data-slot="sidebar"]');
  if (!aside) {
    throw new Error("no sidebar");
  }
  return within(aside);
}

beforeEach(() => {
  resolvedAction();
  reportError.mockReset();
});

describe("DashShell frame", () => {
  it("draws the shared admin shell: one skip link, one main with the page inside", () => {
    shell();
    expect(
      screen.getAllByRole("link", { name: "Skip to content" })
    ).toHaveLength(1);
    expect(
      within(screen.getByRole("main")).getByText("content")
    ).toBeInTheDocument();
  });

  it("has no theme switcher or layout controls: the lane is light only", () => {
    shell();
    expect(screen.queryByRole("button", { name: RE_THEME })).toBeNull();
    expect(screen.queryByRole("button", { name: RE_LAYOUT })).toBeNull();
  });
});

describe("DashShell navigation", () => {
  it("points Build event at the create route, not a demo event id", () => {
    shell();
    const links = screen.getAllByRole("link", { name: "Build event" });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toHaveAttribute("href", "/dash/events/new");
    }
  });

  it("links event screens into the selected event", () => {
    shell({ event: ticketed });
    const nav = sidebar();
    expect(nav.getByRole("link", { name: RE_ORDERS })).toHaveAttribute(
      "href",
      "/dash/events/evt-1/orders"
    );
    expect(nav.getByRole("link", { name: RE_ATTENDEES })).toHaveAttribute(
      "href",
      "/dash/events/evt-1/attendees"
    );
    expect(nav.getByRole("link", { name: RE_DOOR_BOX_OFFICE })).toHaveAttribute(
      "href",
      "/dash/events/evt-1/door"
    );
    expect(nav.getByRole("link", { name: RE_FINANCE })).toHaveAttribute(
      "href",
      "/dash/events/evt-1/settlement"
    );
    expect(
      nav.getByRole("link", { name: RE_TICKETS_CAPACITY })
    ).toHaveAttribute("href", "/dash/events/evt-1#admission");
  });

  it("offers a non-ticketed event only its editor's tickets item", () => {
    shell({ event: free });
    const nav = sidebar();
    expect(
      nav.getByRole("link", { name: RE_TICKETS_CAPACITY })
    ).toBeInTheDocument();
    expect(nav.queryByRole("link", { name: RE_ORDERS })).toBeNull();
    expect(nav.queryByRole("link", { name: RE_DOOR_BOX_OFFICE })).toBeNull();
    expect(nav.queryByRole("link", { name: RE_FINANCE })).toBeNull();
  });

  it("leaves the event items out when no event is selected", () => {
    shell();
    const nav = sidebar();
    expect(nav.queryByRole("link", { name: RE_ORDERS })).toBeNull();
    expect(nav.getByRole("link", { name: "My events" })).toHaveAttribute(
      "href",
      "/dash/events"
    );
  });

  it("offers only the overview before there is an organiser workspace", () => {
    shell({ currentOrganiser: undefined });
    const nav = sidebar();
    expect(nav.getByRole("link", { name: "Overview" })).toBeInTheDocument();
    expect(nav.queryByRole("link", { name: "Build event" })).toBeNull();
    expect(nav.queryByRole("link", { name: "Team and roles" })).toBeNull();
  });

  it("links Settings to the organiser profile page", () => {
    shell({ event: ticketed });
    expect(sidebar().getByRole("link", { name: RE_SETTINGS })).toHaveAttribute(
      "href",
      "/dash/settings"
    );
  });

  it("marks the current page from the address", () => {
    shell({ event: ticketed });
    // usePathname is mocked to /dash: Overview is current, Orders is not.
    expect(sidebar().getByRole("link", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(
      sidebar().getByRole("link", { name: RE_ORDERS })
    ).not.toHaveAttribute("aria-current");
  });

  it("names the selected event in the top bar, or falls back to the organiser", () => {
    shell({ event: ticketed });
    expect(screen.getAllByText("Harbour Fete").length).toBeGreaterThan(0);
  });
});

describe("DashShell viewer", () => {
  it("shows the real signed-in viewer and the organiser they act for", () => {
    shell();
    expect(screen.getAllByText(VIEWER).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Feel Free Promotions").length).toBeGreaterThan(
      0
    );
    expect(screen.queryByText("Eugine G.")).toBeNull();
    expect(
      screen.getByRole("button", { name: RE_ACCOUNT_MENU })
    ).toHaveAccessibleName(
      `Account menu for AB ${VIEWER} Feel Free Promotions`
    );
  });

  it("sends Support to the contact page", async () => {
    shell();
    fireEvent.click(screen.getByRole("button", { name: RE_ACCOUNT_MENU }));
    expect(
      await screen.findByRole("menuitem", { name: "Support" })
    ).toHaveAttribute("href", "https://barrels.gd/contact/");
  });

  it("does not render a notifications bell", () => {
    shell();
    expect(screen.queryByRole("button", { name: RE_NOTIFICATIONS })).toBeNull();
  });

  it("uses the organiser switcher only with several organisers", () => {
    shell({ currentOrganiser: "beta", organisers });
    expect(screen.getByRole("combobox", { name: "Organiser" })).toHaveValue(
      "beta"
    );
  });

  it("hides the organiser switcher for a single organiser", () => {
    shell({ organisers: organisers.slice(0, 1) });
    expect(screen.queryByRole("combobox", { name: "Organiser" })).toBeNull();
  });
});

describe("DashShell remembered event", () => {
  it("remembers the event the member has open", () => {
    shell({ event: ticketed });
    expect(rememberEventChoice).toHaveBeenCalledWith("evt-1");
  });

  it("does not write a cookie when there is no event", () => {
    shell();
    expect(rememberEventChoice).not.toHaveBeenCalled();
  });

  it("names the account on Sign out, so that an old page signs out nobody else", async () => {
    shell();
    fireEvent.click(
      sidebar().getByRole("button", { name: new RegExp(VIEWER, "u") })
    );
    const out = await screen.findByRole("menuitem", { name: "Sign out" });
    expect(out.closest("form")).toHaveFormValues({ account: "ada" });
  });
});
