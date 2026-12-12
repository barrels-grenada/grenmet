import { describe, expect, it } from "vitest";
import { getPosts } from "@/lib/content";
import {
  adjacentPosts,
  groupByMonth,
  releaseParams,
  releasePath,
  sitemapEntries,
} from "@/lib/releases";

const post = (slug: string, date: string) => ({ slug, date });

describe("releasePath", () => {
  it("puts the file name under /releases", () => {
    expect(releasePath("v1-9-0")).toBe("/releases/v1-9-0");
  });
});

describe("releaseParams", () => {
  it("covers every published post exactly once", () => {
    const slugs = getPosts().map((p) => p.slug);
    const params = releaseParams(getPosts());
    expect(params.map((p) => p.slug)).toEqual(slugs);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs).toContain("v1-9-0");
  });
});

describe("adjacentPosts", () => {
  const list = [
    post("c", "2026-12-01"),
    post("b", "2026-11-20"),
    post("a", "2026-11-01"),
  ];

  it("returns the newer and older neighbour of a post (list is newest first)", () => {
    const result = adjacentPosts(list, "b");
    expect(result.newer?.slug).toBe("c");
    expect(result.older?.slug).toBe("a");
  });

  it("has no newer link on the newest post and no older on the oldest", () => {
    expect(adjacentPosts(list, "c").newer).toBeUndefined();
    expect(adjacentPosts(list, "a").older).toBeUndefined();
  });

  it("has no neighbours for an unknown slug", () => {
    expect(adjacentPosts(list, "zzz")).toEqual({});
  });

  it("chains through the real posts without gaps", () => {
    const posts = getPosts();
    for (const [index, p] of posts.entries()) {
      const { newer, older } = adjacentPosts(posts, p.slug);
      expect(newer?.slug).toBe(posts[index - 1]?.slug);
      expect(older?.slug).toBe(posts[index + 1]?.slug);
    }
  });
});

describe("groupByMonth", () => {
  it("groups newest first by calendar month, keeping order inside a month", () => {
    const groups = groupByMonth([
      post("e", "2026-12-02"),
      post("d", "2026-11-30"),
      post("c", "2026-11-02"),
      post("b", "2026-10-31"),
    ]);
    expect(groups.map((g) => g.month)).toEqual([
      "2026-12",
      "2026-11",
      "2026-10",
    ]);
    expect(groups[1]?.posts.map((p) => p.slug)).toEqual(["d", "c"]);
  });

  it("labels each month in words", () => {
    expect(groupByMonth([post("a", "2026-11-02")])[0]?.label).toBe(
      "November 2026"
    );
  });

  it("returns nothing for no posts", () => {
    expect(groupByMonth([])).toEqual([]);
  });
});

describe("sitemapEntries", () => {
  it("lists the home page and every release page with its date", () => {
    const entries = sitemapEntries("https://commit.barrels.gd/", [
      post("v1-1-0", "2026-11-02"),
      post("v1-0-0", "2026-10-27"),
    ]);
    expect(entries).toEqual([
      { url: "https://commit.barrels.gd", lastModified: "2026-11-02" },
      { url: "https://commit.barrels.gd/changes", lastModified: "2026-11-02" },
      {
        url: "https://commit.barrels.gd/releases/v1-1-0",
        lastModified: "2026-11-02",
      },
      {
        url: "https://commit.barrels.gd/releases/v1-0-0",
        lastModified: "2026-10-27",
      },
    ]);
  });

  it("adds a page for each app that has entries", () => {
    const entries = sitemapEntries(
      "https://commit.barrels.gd",
      [post("v1-1-0", "2026-11-02")],
      ["bookings"]
    );
    expect(entries.map((entry) => entry.url)).toContain(
      "https://commit.barrels.gd/apps/bookings"
    );
  });
});
