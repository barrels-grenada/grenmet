import { describe, expect, it } from "vitest";
import { bodyToMarkdown, bodyToText } from "./lexical";

const text = (value: string, format = 0) => ({
  format,
  text: value,
  type: "text",
});
const block = (type: string, children: unknown[], extra = {}) => ({
  children,
  type,
  ...extra,
});
const body = (...children: unknown[]) => ({ root: { children, type: "root" } });

describe("bodyToMarkdown", () => {
  it("keeps subheadings, emphasis, links and quotes", () => {
    expect(
      bodyToMarkdown(
        body(
          block("heading", [text("What to do")], { tag: "h2" }),
          block("paragraph", [
            text("Read "),
            text("our ", 1),
            block("link", [text("forecast")], { fields: { url: "/weather" } }),
          ]),
          block("quote", [text("Be ready.", 2)])
        )
      )
    ).toBe(
      "## What to do\n\nRead **our** [forecast](/weather)\n\n> _Be ready._"
    );
  });

  it("numbers and nests lists", () => {
    const item = (...children: unknown[]) => block("listitem", children);
    expect(
      bodyToMarkdown(
        body(
          block(
            "list",
            [
              item(text("Water")),
              item(block("list", [item(text("One week"))])),
              item(text("Torch")),
            ],
            { listType: "number" }
          )
        )
      )
    ).toBe("1. Water\n   - One week\n2. Torch");
  });

  it("never reads typed text as markup, and leaves the title the only h1", () => {
    expect(
      bodyToMarkdown(
        body(
          block("heading", [text("Top")], { tag: "h1" }),
          block("paragraph", [text("# 5 *stars* <b>")]),
          block("paragraph", [text("1. January")])
        )
      )
    ).toBe("## Top\n\n\\# 5 \\*stars\\* \\<b\\>\n\n1\\. January");
  });

  it("drops a link's address when it could run code", () => {
    expect(
      bodyToMarkdown(
        body(
          block("paragraph", [
            block("link", [text("here")], {
              fields: { url: "javascript:alert(1)" },
            }),
          ])
        )
      )
    ).toBe("here");
  });

  it("answers nothing for an empty body, and passes plain text on", () => {
    expect(bodyToMarkdown(null)).toBe("");
    expect(bodyToMarkdown("Plain")).toBe("Plain");
    expect(bodyToText(body(block("paragraph", [text("a *b*")])))).toBe("a *b*");
  });
});

it("keeps the words of a link that has a sign-in in it, not the link", () => {
  const link = (url: string) =>
    bodyToMarkdown(
      body(
        block("paragraph", [block("link", [text("here")], { fields: { url } })])
      )
    );
  for (const url of [
    "https://name:word@example.test/",
    "HTTPS://name@example.test/",
    "//name:word@example.test/",
    "/\\elsewhere.example.test/",
    "http://[",
  ])
    expect(link(url)).toBe("here");
  expect(link("HTTPS://example.test/")).toBe("[here](HTTPS://example.test/)");
});

it("writes a link address so that the page reads what was checked", () => {
  const link = (url: string) =>
    bodyToMarkdown(
      body(
        block("paragraph", [block("link", [text("here")], { fields: { url } })])
      )
    );
  expect(link("/&sol;elsewhere.example.test/")).toBe(
    "[here](/&amp;sol;elsewhere.example.test/)"
  );
  expect(link("https://example.test/?a=1&b=2")).toBe(
    "[here](https://example.test/?a=1&amp;b=2)"
  );
  expect(link("https://example.test\\@elsewhere.example.test/")).toBe("here");
});
