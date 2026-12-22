import { describe, expect, it } from "vitest";
import { isOnSite, publicWhere } from "./publication-window";

const NOW = new Date("2026-10-29T12:00:00.000Z");
const iso = (offsetHours: number) =>
  new Date(NOW.getTime() + offsetHours * 3_600_000).toISOString();

describe("what is on the site", () => {
  it("shows a published item with no window", () => {
    expect(isOnSite({ status: "published" }, NOW)).toBe(true);
  });
  it("never shows a draft or a review copy", () => {
    expect(isOnSite({ status: "draft" }, NOW)).toBe(false);
    expect(isOnSite({ status: "review" }, NOW)).toBe(false);
  });
  it("holds an item back until its show-from time", () => {
    expect(isOnSite({ status: "published", publishAt: iso(1) }, NOW)).toBe(
      false
    );
    expect(isOnSite({ status: "published", publishAt: iso(-1) }, NOW)).toBe(
      true
    );
  });
  it("takes an item off at its take-off time, and not before", () => {
    expect(isOnSite({ status: "published", unpublishAt: iso(-1) }, NOW)).toBe(
      false
    );
    expect(isOnSite({ status: "published", unpublishAt: iso(1) }, NOW)).toBe(
      true
    );
  });
  it("treats an unreadable time as no time", () => {
    expect(
      isOnSite({ status: "published", publishAt: "not a date" }, NOW)
    ).toBe(true);
  });
});

describe("the public query", () => {
  it("requires published status and both windows, plus the caller's conditions", () => {
    const where = publicWhere("stories", NOW, { kind: { equals: "world" } });
    expect(where).toEqual({
      and: [
        { status: { equals: "published" } },
        {
          or: [
            { publishAt: { exists: false } },
            { publishAt: { less_than_equal: NOW.toISOString() } },
          ],
        },
        {
          or: [
            { unpublishAt: { exists: false } },
            { unpublishAt: { greater_than: NOW.toISOString() } },
          ],
        },
        { kind: { equals: "world" } },
      ],
    });
  });
  it.each(["constructor", "toString", "__proto__", "media", "users", ""])(
    "finds nothing public in a collection called '%s'",
    (name) => {
      const where = publicWhere(name, NOW, { slug: { equals: "a" } });
      expect(where).toEqual({ id: { exists: false } });
    }
  );
  it("keeps a live post until its expiry, and a note only while it has one", () => {
    expect(publicWhere("live-posts", NOW).and).toContainEqual({
      or: [
        { expiresAt: { greater_than: NOW.toISOString() } },
        { expiresAt: { exists: false }, kind: { not_equals: "note" } },
      ],
    });
  });
  it("keeps a sky note to its own days, by Grenada's calendar", () => {
    // 02:30 UTC on 30 Oct is still 29 Oct in Grenada.
    const evening = new Date("2026-10-30T02:30:00.000Z");
    expect(publicWhere("discover", evening).and).toContainEqual({
      or: [
        { type: { not_equals: "sky-note" } },
        {
          startsOn: { less_than: "2026-10-30T00:00:00.000Z" },
          endsOn: { greater_than_equal: "2026-10-29T00:00:00.000Z" },
        },
      ],
    });
  });
});
