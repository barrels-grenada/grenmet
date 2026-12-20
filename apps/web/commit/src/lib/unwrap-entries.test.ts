import { MDXContent } from "@content-collections/mdx/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { postComponents } from "@/components/entries";
import { allPosts } from "../../.content-collections/generated";
import type { MdastNode } from "./unwrap-entries";
import { remarkUnwrapEntries } from "./unwrap-entries";

const LI_IN_P = /<p>(?:(?!<\/p>)[\s\S])*<li/u;
const UL_WITH_OTHER = /<ul[^>]*>(?!<li)/u;

const jsx = (name: string, children: MdastNode[] = []): MdastNode => ({
  type: "mdxJsxTextElement",
  name,
  children,
});

describe("remarkUnwrapEntries", () => {
  it("replaces the paragraph inside a section with its entries, as flow elements", () => {
    const entry = jsx("Entry");
    const tree: MdastNode = {
      type: "root",
      children: [
        {
          type: "mdxJsxFlowElement",
          name: "New",
          children: [
            {
              type: "paragraph",
              children: [entry, { type: "text", value: "\n" }, entry],
            },
          ],
        },
      ],
    };
    remarkUnwrapEntries()(tree);
    const section = tree.children?.[0];
    expect(section?.children?.map((c) => c.type)).toEqual([
      "mdxJsxFlowElement",
      "mdxJsxFlowElement",
    ]);
  });

  it("leaves paragraphs elsewhere alone", () => {
    const tree: MdastNode = {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", value: "x" }] },
      ],
    };
    remarkUnwrapEntries()(tree);
    expect(tree.children?.[0]?.type).toBe("paragraph");
  });
});

describe("compiled release posts", () => {
  for (const slug of ["v1-22-0", "v1-21-0"]) {
    it(`${slug} renders valid list markup`, () => {
      const post = allPosts.find((p) => p.slug === slug);
      expect(post).toBeDefined();
      const html = renderToStaticMarkup(
        createElement(MDXContent, {
          code: post?.body ?? "",
          components: postComponents(slug),
        })
      );
      expect(html).toContain("<li");
      expect(html).not.toMatch(LI_IN_P);
      expect(html).not.toMatch(UL_WITH_OTHER);
    });
  }
});
