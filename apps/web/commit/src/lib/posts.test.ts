import { describe, expect, it } from "vitest";
import type { PostSummary } from "@/lib/posts";
import { publishedPosts } from "@/lib/posts";
import { allPosts } from "../../.content-collections/generated";

const post = (overrides: Partial<PostSummary>): PostSummary => ({
  date: "2026-10-27",
  draft: false,
  slug: "a",
  summary: "Summary",
  title: "Title",
  ...overrides,
});

describe("publishedPosts", () => {
  it("drops drafts and sorts newest first", () => {
    const result = publishedPosts([
      post({ slug: "old", date: "2026-01-01" }),
      post({ slug: "draft", date: "2026-12-01", draft: true }),
      post({ slug: "new", date: "2026-11-01" }),
    ]);
    expect(result.map((p) => p.slug)).toEqual(["new", "old"]);
  });

  it("orders same-day posts without a release by slug", () => {
    const result = publishedPosts([post({ slug: "b" }), post({ slug: "a" })]);
    expect(result.map((p) => p.slug)).toEqual(["a", "b"]);
  });

  it("puts the newer release first on the same day", () => {
    const result = publishedPosts([
      post({ slug: "v1-12-0", release: "1.12.0" }),
      post({ slug: "v1-13-0", release: "1.13.0" }),
    ]);
    expect(result.map((p) => p.slug)).toEqual(["v1-13-0", "v1-12-0"]);
  });

  it("compares release parts as numbers, not text", () => {
    const result = publishedPosts([
      post({ slug: "v1-9-0", release: "1.9.0" }),
      post({ slug: "v1-10-0", release: "1.10.0" }),
    ]);
    expect(result.map((p) => p.slug)).toEqual(["v1-10-0", "v1-9-0"]);
  });

  it("puts same-day posts without a release after release posts", () => {
    const result = publishedPosts([
      post({ slug: "a-note" }),
      post({ slug: "v1-0-0", release: "1.0.0" }),
    ]);
    expect(result.map((p) => p.slug)).toEqual(["v1-0-0", "a-note"]);
  });

  it("still sorts by date before release", () => {
    const result = publishedPosts([
      post({ slug: "v1-13-0", release: "1.13.0", date: "2026-11-27" }),
      post({ slug: "v1-14-0", release: "1.14.0", date: "2026-11-28" }),
      post({ slug: "note", date: "2026-11-29" }),
    ]);
    expect(result.map((p) => p.slug)).toEqual(["note", "v1-14-0", "v1-13-0"]);
  });
});

describe("content/posts", () => {
  it("has the 1.0.0 post as a published entry", () => {
    const first = allPosts.find((p) => p.release === "1.0.0");
    expect(first?.slug).toBe("v1-0-0");
    expect(first?.draft).toBe(false);
  });

  it("uses unique release numbers", () => {
    const releases = allPosts.flatMap((p) => (p.release ? [p.release] : []));
    expect(new Set(releases).size).toBe(releases.length);
  });
});
