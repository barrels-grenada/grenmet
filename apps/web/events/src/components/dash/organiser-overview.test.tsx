import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ManagedEvent, SettlementSummary } from "@/domain/types";
import { makeManagedEvent, makeOrganiser } from "@/test/factories";
import {
  countListings,
  issuedBreakdown,
  OrganiserOverview,
  overviewOrder,
  salesTotals,
} from "./organiser-overview";

const RE_NO_TICKETED_EVENTS_YET = /No ticketed events yet/u;
const RE_SAMPLE_DATA = /sample data/iu;
const RE_BUILD_EVENT = /Build event/u;
const RE_ONLINE_PAYMENTS_ARE_NOT_TOTALLED_HERE =
  /Online payments are not totalled here/u;

vi.mock("next/navigation", () => ({
  usePathname: () => "/dash",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("@/data/actions", () => ({
  finishUpload: () => undefined,
  saveOrganiserLogo: () => undefined,
  startUpload: () => undefined,
  switchOrganiser: () => undefined,
}));

const NO_SALES_LABEL = RE_NO_TICKETED_EVENTS_YET;
const SAMPLE_LABEL = RE_SAMPLE_DATA;
const BUILD_EVENT_LABEL = RE_BUILD_EVENT;

const NOW = new Date("2026-10-17T12:00:00Z");

function managed(overrides: Partial<ManagedEvent>): ManagedEvent {
  return makeManagedEvent({ id: "evt-x", title: "Untitled", ...overrides });
}

const listings: ManagedEvent[] = [
  managed({
    id: "evt-a",
    title: "Harbour Lights Fete",
    startsAt: "2026-11-01T20:00:00Z",
    endsAt: "2026-11-01T23:00:00Z",
  }),
  managed({
    id: "evt-b",
    title: "Past Jam",
    startsAt: "2026-09-01T20:00:00Z",
    endsAt: "2026-09-01T23:00:00Z",
  }),
  managed({
    id: "evt-c",
    title: "Secret Draft",
    status: "draft",
    startsAt: "2026-12-01T20:00:00Z",
    endsAt: "2026-12-01T23:00:00Z",
  }),
];

function summary(overrides: Partial<SettlementSummary>): SettlementSummary {
  return {
    admitted: 0,
    cancelled: 0,
    claimed: 0,
    refunded: 0,
    cashCollectedMinor: 0,
    cashCountedMinor: 0,
    cashExpectedMinor: 0,
    issued: 0,
    issues: 0,
    listingId: "evt-s",
    startsAt: "2026-11-01T20:00:00Z",
    status: "published",
    title: "Summary",
    ...overrides,
  };
}

describe("overviewOrder", () => {
  it("lists upcoming events soonest first, then ended ones most recent first", () => {
    const ordered = overviewOrder(
      [
        managed({
          id: "old",
          startsAt: "2026-08-01T20:00:00Z",
          endsAt: "2026-08-01T23:00:00Z",
        }),
        managed({
          id: "later",
          startsAt: "2026-12-20T20:00:00Z",
          endsAt: "2026-12-20T23:00:00Z",
        }),
        managed({
          id: "recent",
          startsAt: "2026-10-10T20:00:00Z",
          endsAt: "2026-10-10T23:00:00Z",
        }),
        managed({
          id: "soon",
          startsAt: "2026-10-30T20:00:00Z",
          endsAt: "2026-10-30T23:00:00Z",
        }),
      ],
      NOW
    );
    expect(ordered.map((event) => event.id)).toEqual([
      "soon",
      "later",
      "recent",
      "old",
    ]);
  });

  it("does not mutate the list it is given", () => {
    const input = [
      managed({
        id: "b",
        startsAt: "2026-12-01T20:00:00Z",
        endsAt: "2026-12-01T23:00:00Z",
      }),
      managed({
        id: "a",
        startsAt: "2026-11-01T20:00:00Z",
        endsAt: "2026-11-01T23:00:00Z",
      }),
    ];
    overviewOrder(input, NOW);
    expect(input.map((event) => event.id)).toEqual(["b", "a"]);
  });
});

describe("salesTotals", () => {
  it("adds the ticket counts and cash across the ticketed events", () => {
    expect(
      salesTotals([
        summary({
          issued: 40,
          claimed: 34,
          refunded: 4,
          cancelled: 2,
          admitted: 31,
          cashCollectedMinor: 15_000,
        }),
        summary({
          issued: 10,
          claimed: 10,
          admitted: 2,
          cashCollectedMinor: 2500,
        }),
      ])
    ).toEqual({
      active: 44,
      admitted: 33,
      cancelledTickets: 2,
      cashMinor: 17_500,
      issued: 50,
      refunded: 4,
    });
  });

  it("counts a holder-cancelled ticket as not active", () => {
    const totals = salesTotals([
      summary({ issued: 3, claimed: 1, refunded: 1, cancelled: 1 }),
    ]);
    expect(totals.active).toBe(1);
  });

  it("is all zeros with no ticketed events", () => {
    expect(salesTotals([])).toEqual({
      active: 0,
      admitted: 0,
      cancelledTickets: 0,
      cashMinor: 0,
      issued: 0,
      refunded: 0,
    });
  });
});

describe("issuedBreakdown", () => {
  it("starts with active and issued counts and omits zero adjustments", () => {
    expect(
      issuedBreakdown({
        active: 44,
        cancelledTickets: 2,
        issued: 50,
        refunded: 4,
      })
    ).toBe("44 active · 50 issued · 4 refunded · 2 cancelled");
    expect(
      issuedBreakdown({
        active: 10,
        cancelledTickets: 0,
        issued: 10,
        refunded: 0,
      })
    ).toBe("10 active · 10 issued");
  });
});

describe("OrganiserOverview sales panel", () => {
  it("shows the totals from settlement, labelled, and not online revenue", () => {
    render(
      <OrganiserOverview
        listings={listings}
        now={NOW}
        organiser={makeOrganiser({ name: "Feel Free Promotions" })}
        settlement={[
          summary({
            issued: 40,
            claimed: 34,
            refunded: 4,
            cancelled: 2,
            admitted: 31,
            cashCollectedMinor: 15_000,
            listingId: "evt-a",
            title: "Harbour Lights Fete",
          }),
          summary({
            issued: 10,
            claimed: 10,
            admitted: 2,
            cashCollectedMinor: 2500,
            listingId: "evt-b",
            title: "Past Jam",
          }),
        ]}
        viewerAccount="ada"
        viewerName="Ada Byron"
      />
    );
    const panel = screen
      .getByRole("heading", { name: "Ticket sales" })
      .closest("section");
    expect(panel).not.toBeNull();
    const scoped = within(panel as HTMLElement);
    expect(scoped.getByText("Tickets active")).toBeInTheDocument();
    expect(scoped.getByText("44")).toBeInTheDocument();
    expect(
      scoped.getByText("44 active · 50 issued · 4 refunded · 2 cancelled")
    ).toBeInTheDocument();
    expect(scoped.queryByText("Tickets issued")).toBeNull();
    expect(scoped.getByText("33")).toBeInTheDocument();
    expect(scoped.getByText("EC$175.00")).toBeInTheDocument();
    expect(
      scoped.getByText(RE_ONLINE_PAYMENTS_ARE_NOT_TOTALLED_HERE)
    ).toBeInTheDocument();
    expect(scoped.queryByText(NO_SALES_LABEL)).toBeNull();

    const table = within(screen.getByRole("table"));
    const headers = table.getAllByRole("columnheader");
    const activeColumn = headers.indexOf(
      table.getByRole("columnheader", { name: "Active" })
    );
    const issuedColumn = headers.indexOf(
      table.getByRole("columnheader", { name: "Issued (all)" })
    );
    const counts = table
      .getAllByRole("row")
      .slice(1)
      .map((row) => {
        const cells = within(row).getAllByRole("cell");
        return [
          cells[activeColumn]?.textContent,
          cells[issuedColumn]?.textContent,
        ];
      });
    expect(counts).toEqual([
      ["34", "40"],
      ["10", "10"],
    ]);
  });

  it("says there are no sales yet when no ticketed event has settlement", () => {
    render(
      <OrganiserOverview
        listings={listings}
        now={NOW}
        organiser={makeOrganiser({ name: "Feel Free Promotions" })}
        viewerAccount="ada"
        viewerName="Ada Byron"
      />
    );
    expect(screen.getByText(NO_SALES_LABEL)).toBeInTheDocument();
    expect(screen.queryByText("Tickets active")).toBeNull();
  });
});

describe("countListings", () => {
  it("counts published, upcoming and draft listings from the API rows", () => {
    expect(countListings(listings, NOW)).toEqual({
      drafts: 1,
      published: 2,
      total: 3,
      upcoming: 1,
    });
  });

  it("is all zeros with no listings", () => {
    expect(countListings([], NOW)).toEqual({
      drafts: 0,
      published: 0,
      total: 0,
      upcoming: 0,
    });
  });
});

describe("OrganiserOverview", () => {
  it("lists real event titles, says there are no sales yet and shows settlement", () => {
    render(
      <OrganiserOverview
        listings={listings}
        now={NOW}
        organiser={makeOrganiser({ name: "Feel Free Promotions" })}
        viewerAccount="ada"
        viewerName="Ada Byron"
      />
    );

    expect(screen.getAllByText("Harbour Lights Fete").length).toBeGreaterThan(
      0
    );
    expect(screen.getByText("Secret Draft")).toBeInTheDocument();
    expect(screen.getByText(NO_SALES_LABEL)).toBeInTheDocument();
    expect(
      screen.getByText("No ticketed events to settle yet.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Demo workspace")).toBeNull();
    expect(screen.queryByText(SAMPLE_LABEL)).toBeNull();
  });

  it("shows an empty state with a create link when there are no listings", () => {
    render(
      <OrganiserOverview
        listings={[]}
        now={NOW}
        organiser={makeOrganiser({ name: "Feel Free Promotions" })}
        viewerAccount="ada"
        viewerName="Ada Byron"
      />
    );

    expect(screen.getByText("No events yet.")).toBeInTheDocument();
    expect(screen.getByText("No upcoming event.")).toBeInTheDocument();
    const main = screen.getByRole("main");
    for (const link of within(main).getAllByRole("link", {
      name: BUILD_EVENT_LABEL,
    })) {
      expect(link).toHaveAttribute("href", "/dash/events/new");
    }
  });
});

describe("OrganiserOverview next event", () => {
  const next = managed({
    id: "evt-n",
    title: "Harbour Fete",
    admission: "ticketed",
    capacity: 800,
    venue: "Port Louis Marina",
    startsAt: "2026-10-20T00:00:00Z",
    endsAt: "2026-10-20T04:00:00Z",
    tiers: [
      {
        allocation: 800,
        held: 0,
        id: "t1",
        name: "General",
        perAccountLimit: 6,
        price: { amountMinor: 5000, currency: "XCD" },
        remaining: 188,
      },
    ],
  });

  function renderNext(door: { links: number; paired: number } | null) {
    return render(
      <OrganiserOverview
        door={door}
        listings={[next, ...listings]}
        now={NOW}
        organiser={makeOrganiser({ name: "Feel Free Promotions" })}
        settlement={[
          summary({ listingId: "evt-n", claimed: 612, admitted: 4, issues: 0 }),
        ]}
        viewerAccount="ada"
        viewerName="Ada Byron"
      />
    );
  }

  it("leads with the event: countdown, tickets sold against capacity, door team and gate phones", () => {
    renderNext({ links: 8, paired: 6 });
    const panel = screen
      .getByRole("heading", { name: "Harbour Fete", level: 2 })
      .closest("section") as HTMLElement;
    const scoped = within(panel);
    expect(scoped.getByText("In 2 days")).toBeInTheDocument();
    expect(scoped.getByText("612 of 800")).toBeInTheDocument();
    expect(
      scoped.getByRole("progressbar", { name: "Tickets sold" })
    ).toBeInTheDocument();
    expect(scoped.getByText("188")).toBeInTheDocument();
    expect(scoped.getByText("6 of 8 links opened")).toBeInTheDocument();
    expect(scoped.getByText("6 paired")).toBeInTheDocument();
    expect(scoped.getByRole("link", { name: "Orders" })).toHaveAttribute(
      "href",
      "/dash/events/evt-n/orders"
    );
    expect(
      scoped.getByRole("link", { name: "Door and box office" })
    ).toHaveAttribute("href", "/dash/events/evt-n/door");
    expect(
      scoped.getByRole("link", { name: "View public page" })
    ).toBeInTheDocument();
  });

  it("leaves the door team and gate phones out when they cannot be read", () => {
    renderNext(null);
    expect(screen.queryByText("Door team")).toBeNull();
    expect(screen.queryByText("Gate phones")).toBeNull();
    expect(screen.getByText("612 of 800")).toBeInTheDocument();
  });

  it("lists what is left before the night with a written status", () => {
    renderNext({ links: 8, paired: 6 });
    const todo = within(
      screen
        .getByRole("heading", { name: "To do before the night" })
        .closest("div[data-slot=card]") as HTMLElement
    );
    expect(todo.getByText("Door team invitations")).toBeInTheDocument();
    expect(todo.getByText("2 links not opened yet.")).toBeInTheDocument();
    expect(todo.getAllByText("Needed").length).toBe(1);
    expect(todo.getAllByText("Ready").length).toBeGreaterThan(1);
    expect(todo.getByRole("link", { name: "Open door" })).toHaveAttribute(
      "href",
      "/dash/events/evt-n/door"
    );
  });
});

describe("OrganiserOverview notice", () => {
  it("draws the notice inside the shell's main, not beside it", () => {
    render(
      <OrganiserOverview
        listings={listings}
        notice={<p role="note">Awaiting verification</p>}
        now={NOW}
        organiser={makeOrganiser({ name: "Feel Free Promotions" })}
        viewerAccount="ada"
        viewerName="Ada Byron"
      />
    );
    expect(
      within(screen.getByRole("main")).getByRole("note")
    ).toBeInTheDocument();
  });
});
