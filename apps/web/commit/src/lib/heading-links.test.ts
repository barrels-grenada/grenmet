import { describe, expect, it } from "vitest";
import { allPosts } from "../../.content-collections/generated";
import type { HastNode } from "./heading-links";
import { rehypeHeadingLinks, slugify } from "./heading-links";

const text = (value: string): HastNode => ({ type: "text", value });
const h3 = (...children: HastNode[]): HastNode => ({
  type: "element",
  tagName: "h3",
  properties: {},
  children,
});
const run = (children: HastNode[], prefix = "v1-0-0"): HastNode => {
  const tree: HastNode = { type: "root", children };
  rehypeHeadingLinks({ prefix })(tree);
  return tree;
};

describe("slugify", () => {
  it("lowercases and joins words with hyphens", () => {
    expect(slugify("A rollback note!")).toBe("a-rollback-note");
  });
  it("falls back to section for text with no letters", () => {
    expect(slugify("???")).toBe("section");
  });
});

describe("rehypeHeadingLinks", () => {
  it("gives each ### heading a prefixed id and a plain #id link", () => {
    const tree = run([h3(text("Bookings"))]);
    const heading = tree.children?.[0];
    expect(heading?.properties?.id).toBe("v1-0-0-bookings");
    const link = heading?.children?.at(-1);
    expect(link?.tagName).toBe("a");
    expect(link?.properties?.href).toBe("#v1-0-0-bookings");
    expect(link?.properties?.ariaLabel).toBe("Link to Bookings");
  });

  it("keeps ids unique when a heading repeats", () => {
    const tree = run([h3(text("Fixed")), h3(text("Fixed"))]);
    const ids = tree.children?.map((c) => c.properties?.id);
    expect(ids).toEqual(["v1-0-0-fixed", "v1-0-0-fixed-2"]);
  });

  it("reads text through inline elements and leaves other headings alone", () => {
    const code: HastNode = {
      type: "element",
      tagName: "code",
      properties: {},
      children: [text("openapi.json")],
    };
    const h2: HastNode = {
      type: "element",
      tagName: "h2",
      properties: {},
      children: [text("Other")],
    };
    const tree = run([h3(text("The "), code), h2]);
    expect(tree.children?.[0]?.properties?.id).toBe("v1-0-0-the-openapi-json");
    expect(tree.children?.[1]?.properties?.id).toBeUndefined();
  });
});

describe("compiled posts", () => {
  it("have heading ids in the compiled body", () => {
    const post = allPosts.find((p) => p.slug === "v1-9-0");
    expect(post?.body).toContain("v1-9-0-bookings");
  });

  it("have unique ids inside each post, none empty, and every ### has one", () => {
    let total = 0;
    for (const p of allPosts) {
      const own = [...p.body.matchAll(/id:"([^"]+)"/gu)].map((m) => m[1]);
      const headings = p.content.match(/^### /gmu)?.length ?? 0;
      expect(own.length).toBe(headings);
      expect(new Set(own).size).toBe(own.length);
      for (const id of own) {
        expect(id?.startsWith(`${p.slug}-`)).toBe(true);
      }
      total += own.length;
    }
    expect(total).toBeGreaterThan(50);
  });
});
