import { describe, expect, it } from "vitest";
import type { InviteListResult } from "@/data/volunteer-actions";
import type { SettlementSummary } from "@/domain/types";
import { makeManagedEvent } from "@/test/factories";
import {
  countdownLabel,
  doorTeamOf,
  nextEventOf,
  ticketsSold,
  todoBefore,
} from "./next-event";

const NOW = new Date("2026-12-19T15:00:00Z");

function at(id: string, startsAt: string, extra = {}) {
  const start = new Date(startsAt);
  return makeManagedEvent({
    id,
    startsAt,
    endsAt: new Date(start.getTime() + 3 * 3_600_000).toISOString(),
    ...extra,
  });
}

function row(overrides: Partial<SettlementSummary> = {}): SettlementSummary {
  return {
    admitted: 0,
    cancelled: 0,
    cashCollectedMinor: 0,
    cashCountedMinor: 0,
    cashExpectedMinor: 0,
    claimed: 0,
    issued: 0,
    issues: 0,
    listingId: "e",
    refunded: 0,
    startsAt: "2026-12-27T00:00:00Z",
    status: "published",
    title: "T",
    ...overrides,
  };
}

describe("nextEventOf", () => {
  it("is the soonest event that has not ended", () => {
    const next = nextEventOf(
      [
        at("past", "2026-12-01T20:00:00Z"),
        at("later", "2027-01-10T20:00:00Z"),
        at("soon", "2026-12-27T20:00:00Z"),
      ],
      NOW
    );
    expect(next?.id).toBe("soon");
  });

  it("prefers a published event over an earlier draft, and skips cancelled ones", () => {
    const next = nextEventOf(
      [
        at("draft", "2026-12-21T20:00:00Z", { status: "draft" }),
        at("gone", "2026-12-20T20:00:00Z", { status: "cancelled" }),
        at("live", "2026-12-30T20:00:00Z"),
      ],
      NOW
    );
    expect(next?.id).toBe("live");
  });

  it("falls back to a draft, and to null when nothing is upcoming", () => {
    expect(
      nextEventOf([at("d", "2026-12-30T20:00:00Z", { status: "draft" })], NOW)
        ?.id
    ).toBe("d");
    expect(nextEventOf([at("past", "2026-12-01T20:00:00Z")], NOW)).toBeNull();
    expect(nextEventOf([], NOW)).toBeNull();
  });
});

describe("countdownLabel", () => {
  it("counts Grenada calendar days", () => {
    expect(countdownLabel(at("a", "2026-12-28T00:00:00Z"), NOW)).toBe(
      "In 8 days"
    );
    expect(countdownLabel(at("a", "2026-12-20T20:00:00Z"), NOW)).toBe(
      "Tomorrow"
    );
    expect(countdownLabel(at("a", "2026-12-19T23:00:00Z"), NOW)).toBe("Today");
  });

  it("says happening now once it has started", () => {
    expect(countdownLabel(at("a", "2026-12-19T14:00:00Z"), NOW)).toBe(
      "Happening now"
    );
  });

  it("uses the Grenada date, not UTC, across midnight", () => {
    // 02:00 UTC on the 20th is 22:00 on the 19th in Grenada (UTC-4).
    expect(countdownLabel(at("a", "2026-12-20T02:00:00Z"), NOW)).toBe("Today");
  });
});

describe("ticketsSold", () => {
  it("uses the settlement row against the event's capacity", () => {
    const event = at("e", "2026-12-27T20:00:00Z", {
      admission: "ticketed",
      capacity: 800,
    });
    expect(ticketsSold(event, row({ claimed: 612 }))).toEqual({
      capacity: 800,
      sold: 612,
    });
  });

  it("has nothing for a free event or a missing row", () => {
    expect(
      ticketsSold(at("e", "2026-12-27T20:00:00Z", { admission: "free" }), row())
    ).toBeNull();
    expect(
      ticketsSold(
        at("e", "2026-12-27T20:00:00Z", { admission: "ticketed" }),
        undefined
      )
    ).toBeNull();
  });
});

describe("doorTeamOf", () => {
  const invite = (
    bound: boolean,
    revoked = false,
    openBy = "2026-12-27T00:00:00Z"
  ) => ({
    accessUntil: "2026-12-28T00:00:00Z",
    bound,
    createdAt: "2026-12-19T00:00:00Z",
    inviteId: crypto.randomUUID(),
    openBy,
    revoked,
  });

  it("counts live links and the ones a phone has opened, ignoring revoked", () => {
    const result: InviteListResult = {
      ok: true,
      canInvite: true,
      invites: [invite(true), invite(true), invite(false), invite(true, true)],
    };
    expect(doorTeamOf(result, NOW)).toEqual({ links: 3, paired: 2 });
  });

  it("leaves out links that expired unopened, but keeps opened ones past their deadline", () => {
    const result: InviteListResult = {
      ok: true,
      canInvite: true,
      invites: [
        invite(false, false, "2026-12-18T00:00:00Z"),
        invite(true, false, "2026-12-18T00:00:00Z"),
        invite(false),
      ],
    };
    expect(doorTeamOf(result, NOW)).toEqual({ links: 2, paired: 1 });
  });

  it("is null when the list could not be read", () => {
    expect(
      doorTeamOf({ ok: false, error: "x", forbidden: true }, NOW)
    ).toBeNull();
    expect(doorTeamOf(null, NOW)).toBeNull();
  });
});

describe("todoBefore", () => {
  const ticketed = at("e1", "2026-12-27T20:00:00Z", {
    admission: "ticketed",
    tiers: [
      {
        allocation: 100,
        held: 0,
        id: "t",
        name: "General",
        perAccountLimit: 4,
        price: { amountMinor: 5000, currency: "XCD" },
        remaining: 40,
      },
    ],
  });
  const byId = (items: ReturnType<typeof todoBefore>) =>
    Object.fromEntries(items.map((item) => [item.id, item]));

  it("flags a draft as needing publishing", () => {
    const items = todoBefore(
      at("d", "2026-12-27T20:00:00Z", { status: "draft", admission: "free" }),
      undefined,
      null
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "publish", status: "needed" });
  });

  it("flags a ticketed event with no tier, no links and no phones", () => {
    const items = byId(
      todoBefore(makeManagedEvent({ ...ticketed, tiers: [] }), row(), {
        links: 0,
        paired: 0,
      })
    );
    expect(items.tiers?.status).toBe("needed");
    expect(items["door-team"]?.status).toBe("needed");
    expect(items["gate-phones"]?.status).toBe("needed");
    expect(items.settlement?.status).toBe("ready");
  });

  it("counts links not opened yet and paired phones", () => {
    const items = byId(todoBefore(ticketed, row(), { links: 8, paired: 6 }));
    expect(items["door-team"]).toMatchObject({
      status: "needed",
      detail: "2 links not opened yet.",
    });
    expect(items["gate-phones"]).toMatchObject({
      status: "ready",
      detail: "6 phones paired.",
    });
    expect(items.tiers?.detail).toBe("1 tier, 40 tickets left.");
  });

  it("is ready when every link is open", () => {
    const items = byId(todoBefore(ticketed, row(), { links: 2, paired: 2 }));
    expect(items["door-team"]?.status).toBe("ready");
  });

  it("leaves the door rows out when the links are unreadable", () => {
    const items = byId(todoBefore(ticketed, row(), null));
    expect(items["door-team"]).toBeUndefined();
    expect(items["gate-phones"]).toBeUndefined();
  });

  it("flags settlement issues and links them to finance", () => {
    const items = byId(todoBefore(ticketed, row({ issues: 3 }), null));
    expect(items.settlement).toMatchObject({
      status: "needed",
      detail: "3 issues to look at.",
      href: "/dash/events/e1/settlement",
    });
  });
});
