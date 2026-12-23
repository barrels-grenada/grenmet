import type {
  PublicWarning,
  PublicWarningLater,
  PublicWarnings,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { learn, mostSevere, readFeed } from "@/lib/public-warnings";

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
    });
  });

  it("keeps all of them, in their order, where there is room", () => {
    const all = { inEffect: [storm, ...mild], later: [wind, red] };
    expect(mostSevere(all, Number.POSITIVE_INFINITY)).toEqual({
      ...all,
      more: 0,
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
