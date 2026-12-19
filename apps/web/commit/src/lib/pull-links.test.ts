import { describe, expect, it } from "vitest";
import { allPosts } from "../../.content-collections/generated";
import { GITHUB_REPOSITORY } from "./github";
import type { MdastNode } from "./pull-links";
import { remarkPullLinks } from "./pull-links";

const text = (value: string): MdastNode => ({ type: "text", value });
const run = (children: MdastNode[]): MdastNode => {
  const tree: MdastNode = {
    type: "root",
    children: [{ type: "paragraph", children }],
  };
  remarkPullLinks()(tree);
  return tree.children?.[0] as MdastNode;
};

describe("remarkPullLinks", () => {
  it("links #1234 to the pull request and keeps the text around it", () => {
    const para = run([text("Added a thing (#1234).")]);
    expect(para.children).toEqual([
      text("Added a thing ("),
      {
        type: "link",
        url: `https://github.com/${GITHUB_REPOSITORY}/pull/1234`,
        children: [text("#1234")],
      },
      text(")."),
    ]);
  });

  it("links several references in one text", () => {
    const para = run([text("#123 and #2245")]);
    expect(para.children?.filter((c) => c.type === "link")).toHaveLength(2);
  });

  it("leaves code, existing links, colours and anchors alone", () => {
    const code: MdastNode = { type: "inlineCode", value: "#1234" };
    const link: MdastNode = {
      type: "link",
      url: "https://example.com",
      children: [text("#55")],
    };
    const para = run([
      code,
      link,
      text(
        "colour #fff, #12abc, /#123, a#123, #000, #111, #000000, #12, #1234567"
      ),
    ]);
    expect(para.children).toEqual([
      code,
      link,
      text(
        "colour #fff, #12abc, /#123, a#123, #000, #111, #000000, #12, #1234567"
      ),
    ]);
  });
});

describe("compiled posts", () => {
  it("link pull requests in the compiled body", () => {
    const post = allPosts.find((p) => p.slug === "v1-22-0");
    expect(post?.body).toContain("/pull/2747");
  });
});
