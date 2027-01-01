import type { AccessArgs } from "payload";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canPublish, isEditor, PUBLISH_KEYS, readPosts } from "./access";
import { publicWhere } from "./lib/publication-window";

describe("publishing roles", () => {
  it("requires a designated editor", () => {
    expect(isEditor(null)).toBe(false);
    expect(isEditor({ id: 1, role: "author" })).toBe(false);
    expect(isEditor({ id: 2, permissionKeys: ["cms.article.edit.all"] })).toBe(
      true
    );
  });
});

describe("section publishing", () => {
  it("grants each section only to its own key", () => {
    const deskLead = { id: 3, permissionKeys: [PUBLISH_KEYS["desk-updates"]] };
    expect(canPublish(deskLead, PUBLISH_KEYS["desk-updates"])).toBe(true);
    expect(canPublish(deskLead, PUBLISH_KEYS.stories)).toBe(false);
    expect(canPublish({ id: 4, isSuperuser: true }, PUBLISH_KEYS.stories)).toBe(
      true
    );
    expect(canPublish(null, PUBLISH_KEYS.stories)).toBe(false);
  });
});

describe("reading posts", () => {
  afterEach(() => vi.useRealTimers());
  const read = (collection: string, user?: object) =>
    readPosts(collection)({ req: { user } } as unknown as AccessArgs);

  it("lets staff read every post", () => {
    expect(
      read("stories", { id: 1, permissionKeys: ["cms.article.create"] })
    ).toBe(true);
  });
  it("gives a signed-in account without weather keys only what is public", () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00.000Z") });
    expect(
      read("stories", { id: 2, permissionKeys: ["cms.signal.write"] })
    ).toEqual(publicWhere("stories", new Date()));
  });
  it("holds a signed-out request to the feed's rule, at the time it asks", () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00.000Z") });
    for (const slug of Object.keys(PUBLISH_KEYS))
      expect(read(slug)).toEqual(publicWhere(slug, new Date()));
    const before = read("stories");
    vi.setSystemTime(new Date("2026-12-01T12:01:00.000Z"));
    expect(read("stories")).not.toEqual(before);
  });
});
