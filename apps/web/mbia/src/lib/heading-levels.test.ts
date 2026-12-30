import { describe, expect, it } from "vitest";
import { rehypeHeadingLevels } from "@/lib/heading-levels";

function levels(...tags: string[]): (string | undefined)[] {
  const tree = { children: tags.map((tagName) => ({ tagName })) };
  rehypeHeadingLevels()(tree);
  return tree.children.map((node) => node.tagName);
}

describe("rehypeHeadingLevels", () => {
  it("starts a page of h3 headings at h2 and keeps them equal", () => {
    expect(levels("h3", "p", "h3", "h4")).toEqual(["h2", "p", "h2", "h3"]);
  });

  it("never skips a level", () => {
    expect(levels("h2", "h4", "h5", "h2")).toEqual(["h2", "h3", "h4", "h2"]);
  });

  it("puts a smaller heading that comes first at the top level", () => {
    expect(levels("h3", "h2", "h3")).toEqual(["h2", "h2", "h3"]);
  });

  it("leaves a good order and a page without headings alone", () => {
    expect(levels("h2", "h3", "h2")).toEqual(["h2", "h3", "h2"]);
    expect(levels("p", "ul")).toEqual(["p", "ul"]);
  });
});
