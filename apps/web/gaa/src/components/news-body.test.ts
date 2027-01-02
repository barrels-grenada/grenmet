import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NewsBody } from "@/components/news-body";

const htmlOf = (text: string) =>
  renderToStaticMarkup(
    createElement(NewsBody, {
      article: {
        slug: "example",
        title: "Example",
        summary: "Example",
        cover: null,
        markdown: text,
      },
    })
  );

describe("NewsBody CMS Markdown", () => {
  it("escapes HTML and leaves MDX-like expressions as text", () => {
    const html = htmlOf(
      '<img src="https://example.test/x" onerror="alert(1)">\n\n{1 + 2} and **bold**'
    );
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).toContain("{1 + 2} and <strong>bold</strong>");
  });

  it("drops inline and reference pictures", () => {
    const html = htmlOf(
      "![remote](https://example.test/x.png) ![local][picture]\n\n[picture]: /x.png"
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("/x.png");
  });

  it("renders tables and task lists", () => {
    const html = htmlOf(
      "| Name | Value |\n| --- | --- |\n| Example | One |\n\n- [x] Done\n- [ ] Pending"
    );
    expect(html).toContain("<th>Name</th>");
    expect(html).toContain("<td>One</td>");
    expect(html).toContain("contains-task-list");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked=""');
  });

  it.each([
    "https://example.test/path",
    "http://example.test",
    "mailto:editor@example.test",
    "/contact",
    "#section",
  ])("links to %s", (address) => {
    expect(htmlOf(`[label](<${address}>)`)).toContain(`href="${address}"`);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "vbscript:msgbox(1)",
    "tel:000",
    "//example.test",
    "/%2Fexample.test",
    "https://example.test/%09x",
    "/&#9;/example.test",
    "/\\example.test",
    "https://user@example.test",
    "https://user:pass@example.test",
    "https://[",
  ])("keeps the label without linking %s", (address) => {
    const html = htmlOf(`[label](<${address}>)`);
    expect(html).not.toContain("href=");
    expect(html).toContain("label");
  });
});
