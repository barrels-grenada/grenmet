import { describe, expect, it } from "vitest";
import { makeManagedEvent } from "@/test/factories";
import { dashNavigation, shellEventOf } from "./dash-navigation";

const ticketed = { id: "evt-1", ticketed: true, title: "Harbour Fete" };
const free = { id: "evt-2", ticketed: false, title: "Open Mic" };

type Nav = ReturnType<typeof dashNavigation>;

function items(nav: Nav) {
  return nav.flatMap((group) => group.items);
}

function urlOf(nav: Nav, id: string): string | undefined {
  return items(nav).find((entry) => entry.id === id)?.url;
}

function ids(nav: Nav): string[] {
  return items(nav).map((entry) => entry.id);
}

describe("dashNavigation with a selected ticketed event", () => {
  const nav = dashNavigation(ticketed);

  it("links each event screen into the event", () => {
    expect(urlOf(nav, "tickets")).toBe("/dash/events/evt-1#admission");
    expect(urlOf(nav, "orders")).toBe("/dash/events/evt-1/orders");
    expect(urlOf(nav, "attendees")).toBe("/dash/events/evt-1/attendees");
    expect(urlOf(nav, "door")).toBe("/dash/events/evt-1/door");
    expect(urlOf(nav, "finance")).toBe("/dash/events/evt-1/settlement");
  });

  it("names the event group after the event", () => {
    expect(nav.find((group) => group.id === "event")?.label).toBe(
      "Harbour Fete"
    );
  });

  it("keeps the organiser screens", () => {
    expect(urlOf(nav, "overview")).toBe("/dash");
    expect(urlOf(nav, "events")).toBe("/dash/events");
    expect(urlOf(nav, "build")).toBe("/dash/events/new");
    expect(urlOf(nav, "team")).toBe("/dash/team");
    expect(urlOf(nav, "settings")).toBe("/dash/settings");
  });

  it("keeps the outlet pages under Door & box office", () => {
    const door = items(nav).find((entry) => entry.id === "door");
    expect(door && "activePrefixes" in door && door.activePrefixes).toEqual([
      "/dash/events/evt-1/outlet",
    ]);
  });
});

describe("dashNavigation with no selected event", () => {
  it("leaves the event group out instead of offering dead links", () => {
    const nav = dashNavigation(null);
    expect(ids(nav)).toEqual([
      "overview",
      "events",
      "build",
      "team",
      "settings",
    ]);
    expect(nav.find((group) => group.id === "event")).toBeUndefined();
  });
});

describe("dashNavigation with a non-ticketed event", () => {
  it("offers only the editor's tickets item, never orders, door or finance", () => {
    expect(ids(dashNavigation(free))).toEqual([
      "overview",
      "events",
      "build",
      "tickets",
      "team",
      "settings",
    ]);
  });
});

describe("dashNavigation without an organiser workspace", () => {
  it("offers only the overview", () => {
    expect(ids(dashNavigation(ticketed, false))).toEqual(["overview"]);
  });
});

describe("dashNavigation URL encoding", () => {
  it("encodes the event id in every event link", () => {
    const nav = dashNavigation({ id: "a b/c", ticketed: true, title: "T" });
    for (const id of ["tickets", "orders", "attendees", "door", "finance"]) {
      expect(urlOf(nav, id)).toContain("/dash/events/a%20b%2Fc");
    }
  });
});

describe("shellEventOf", () => {
  it("marks only ticketed listings as ticketed", () => {
    expect(
      shellEventOf(makeManagedEvent({ admission: "ticketed" })).ticketed
    ).toBe(true);
    expect(shellEventOf(makeManagedEvent({ admission: "free" })).ticketed).toBe(
      false
    );
  });
});
