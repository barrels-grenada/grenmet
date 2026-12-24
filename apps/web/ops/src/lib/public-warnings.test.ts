import type {
  PublicWarning,
  PublicWarningLater,
  PublicWarnings,
} from "@barrelsgd/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicWarningsList } from "@/lib/public-warnings";
import {
  isOlderNews,
  learn,
  mostSevere,
  readFeed,
} from "@/lib/public-warnings";

const NOW = Date.parse("2026-12-24T16:00:30Z");

const flood: PublicWarning = {
  identifier: "test-flood",
  event: "Flood Warning",
  headline: "Flood Warning for Grenada",
  areas: ["Grenada"],
  expires: "2026-12-24T22:00:00Z",
  severity: "Moderate",
  status: "Actual",
};
const storm: PublicWarning = {
  ...flood,
  identifier: "test-storm",
  event: "Tropical Storm Warning",
  severity: "Extreme",
};
const wind: PublicWarningLater = {
  ...flood,
  identifier: "test-wind",
  event: "High Wind Warning",
  group: "Wind",
  starts: "2026-12-25T10:00:00Z",
};

const feed = (overrides: Partial<PublicWarnings> = {}): PublicWarnings => ({
  as_of: "2026-12-24T16:00:00Z",
  groups: [],
  activeCount: 0,
  later: [],
  ...overrides,
});

describe("readFeed", () => {
  it("puts the most severe first, across the hazard groups", () => {
    const read = readFeed(
      feed({
        groups: [
          { name: "Flood", alerts: [flood] },
          { name: "Tropical Cyclone", alerts: [storm] },
        ],
        later: [wind],
      }),
      NOW
    );
    expect(read).toEqual({
      asOf: "2026-12-24T16:00:00Z",
      inEffect: [storm, flood],
      later: [wind],
      practice: 0,
      status: "ok",
      judgedAt: NOW,
    });
  });

  it.each(["Exercise", "Test", "System", "Draft"] as const)(
    "never gives a message with the status %s as a warning",
    (status) => {
      const read = readFeed(
        feed({
          groups: [{ name: "Flood", alerts: [{ ...flood, status }] }],
          later: [
            { ...wind, status },
            { ...wind, identifier: flood.identifier, status },
          ],
        }),
        NOW
      );
      // Two messages: one of them has a part that runs and a part to come.
      expect(read).toMatchObject({ inEffect: [], later: [], practice: 2 });
    }
  );

  it.each(["2026-12-24T15:55:00Z", "2026-12-24T16:02:00Z", "not a time"])(
    "does not take a list made at %s for the present one",
    (as_of) => {
      expect(readFeed(feed({ as_of }), NOW)).toEqual({ status: "unavailable" });
    }
  );
});

describe("mostSevere", () => {
  const mild = [1, 2, 3].map((n) => ({ ...flood, identifier: `test-${n}` }));
  const red: PublicWarningLater = { ...wind, severity: "Extreme" };

  it("never cuts a red one that starts later behind yellow ones in effect", () => {
    expect(mostSevere({ inEffect: mild, later: [wind, red] }, 2)).toEqual({
      inEffect: [mild[0]],
      later: [red],
      more: 3,
      moreInEffect: 2,
    });
  });

  it("keeps a place for one in effect behind worse ones that start later", () => {
    const reds = [1, 2, 3].map((n) => ({
      ...red,
      identifier: `test-red-${n}`,
    }));
    expect(
      mostSevere({ inEffect: [flood], later: [...reds, wind] }, 3)
    ).toEqual({
      inEffect: [flood],
      later: reds.slice(0, 2),
      more: 2,
      moreInEffect: 0,
    });
  });

  it("keeps all of them, in their order, where there is room", () => {
    const all = { inEffect: [storm, ...mild], later: [wind, red] };
    expect(mostSevere(all, Number.POSITIVE_INFINITY)).toEqual({
      ...all,
      more: 0,
      moreInEffect: 0,
    });
  });
});

describe("learn", () => {
  const one = readFeed(
    feed({ groups: [{ name: "Flood", alerts: [flood] }] }),
    NOW
  );
  const none = readFeed(feed(), NOW);

  it("keeps the last list when a read fails, and says that it is not current", () => {
    const known = learn(learn(null, one), { status: "unavailable" });
    expect(known).toEqual({ current: false, last: one });
    expect(learn(known, undefined)).toEqual({ current: false, last: one });
  });

  it("knows nothing when the first read fails", () => {
    expect(learn(null, { status: "unavailable" })).toEqual({
      current: false,
      last: null,
    });
  });

  it("drops a cancelled warning with the next good read", () => {
    expect(learn(learn(null, one), none)).toEqual({
      current: true,
      last: none,
    });
  });
});

describe("readFeed, for a list a moment older than the screen", () => {
  const ends = (identifier: string, expires: string): PublicWarning => ({
    ...flood,
    identifier,
    expires,
  });
  const begins = (identifier: string, starts: string): PublicWarningLater => ({
    ...wind,
    identifier,
    starts,
  });

  it("counts a start that has come since the list was made", () => {
    const read = readFeed(
      feed({
        groups: [
          {
            name: "Flood",
            alerts: [ends("test-ends-next", "2026-12-24T16:00:31Z")],
          },
        ],
        later: [
          begins("test-starts-now", "2026-12-24T16:00:30Z"),
          begins("test-starts-next", "2026-12-24T16:00:31Z"),
        ],
      }),
      NOW
    ) as PublicWarningsList;

    expect(read.inEffect.map((one) => one.identifier)).toEqual([
      "test-ends-next",
      "test-starts-now",
    ]);
    expect(read.later.map((one) => one.identifier)).toEqual([
      "test-starts-next",
    ]);
    // One that has begun is told like any in effect, with its end only.
    expect(read.inEffect.some((one) => "starts" in one)).toBe(false);
  });

  it("cannot say what is left when one in effect has ended since", () => {
    // The API names only the strongest running part: a weaker one may run on.
    const read = readFeed(
      feed({
        groups: [
          {
            name: "Flood",
            alerts: [ends("test-ends-now", "2026-12-24T16:00:30Z"), storm],
          },
        ],
      }),
      NOW
    );
    expect(read).toEqual({ status: "unavailable" });
  });

  it("cannot say it either when a part to come has run and ended since", () => {
    const read = readFeed(
      feed({
        later: [
          {
            ...begins("test-short", "2026-12-24T16:00:05Z"),
            expires: "2026-12-24T16:00:15Z",
          },
        ],
      }),
      Date.parse("2026-12-24T16:00:17Z")
    );
    expect(read).toEqual({ status: "unavailable" });
  });

  it("leaves out an ended exercise or test, and hides no real warning for it", () => {
    const over = "2026-12-24T16:00:10Z";
    const read = readFeed(
      feed({
        groups: [
          {
            name: "Flood",
            alerts: [
              { ...ends("test-drill", over), status: "Exercise" },
              storm,
            ],
          },
        ],
        later: [
          {
            ...begins("test-check", "2026-12-24T16:00:05Z"),
            expires: over,
            status: "Test",
          },
        ],
      }),
      NOW
    );
    expect(read).toMatchObject({ inEffect: [storm], practice: 0 });
  });

  it("names a warning once, by the stronger of its parts that run", () => {
    const stronger: PublicWarningLater = {
      ...begins("test-flood", "2026-12-24T16:00:00Z"),
      severity: "Extreme",
    };
    const weaker: PublicWarningLater = {
      ...begins("test-storm", "2026-12-24T16:00:00Z"),
      severity: "Minor",
    };
    const read = readFeed(
      feed({
        groups: [{ name: "Flood", alerts: [flood, storm] }],
        later: [stronger, weaker],
      }),
      NOW
    ) as PublicWarningsList;

    expect(read.inEffect.map((one) => [one.identifier, one.severity])).toEqual([
      ["test-storm", "Extreme"],
      ["test-flood", "Extreme"],
    ]);
    expect(read.later).toEqual([]);
  });
});

describe("learn, of answers that hold older news", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const listOf = (as_of: string) => readFeed(feed({ as_of }), NOW);
  const newer = listOf("2026-12-24T16:00:20Z");
  const older = listOf("2026-12-24T16:00:05Z");

  it("keeps the newer list, and says when a read failed", () => {
    const known = learn(null, newer);
    expect(learn(known, older)).toBe(known);
    expect(learn(learn(null, older), newer).last).toBe(newer);
    expect(learn(known, { status: "unavailable" }).current).toBe(false);
  });

  it("keeps a warning that has started when a copy judged before comes", () => {
    const list = feed({
      later: [{ ...wind, starts: "2026-12-24T16:00:10Z" }],
    });
    const judged = (at: string) => readFeed(list, Date.parse(at));
    const after = learn(null, judged("2026-12-24T16:00:12Z"));

    expect(learn(after, judged("2026-12-24T16:00:08Z"))).toBe(after);
    expect(after.last?.inEffect).toHaveLength(1);
    // The other way round the start is news.
    const before = learn(null, judged("2026-12-24T16:00:08Z"));
    expect(
      learn(before, judged("2026-12-24T16:00:12Z")).last?.inEffect
    ).toHaveLength(1);
  });

  it("does not hold a time that has not come against a newer answer", () => {
    expect(isOlderNews("2026-12-24T16:00:00Z", "2026-12-24T16:00:20Z")).toBe(
      true
    );
    expect(isOlderNews("2026-12-24T16:00:00Z", "2026-12-24T16:05:00Z")).toBe(
      false
    );
  });
});
