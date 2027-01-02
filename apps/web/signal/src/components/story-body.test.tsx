import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { StoryBody } from "./story-body";

afterEach(cleanup);

it("keeps a phone link, and puts nothing extra on a link", () => {
  render(
    <StoryBody text={{ body: "", markdown: "[Call](tel:+14730000000)" }} />
  );
  const link = screen.getByRole("link", { name: "Call" });
  expect(link.getAttribute("href")).toBe("tel:+14730000000");
  expect(link.hasAttribute("node")).toBe(false);
});

it("shows CMS text as Markdown, never as markup or code", () => {
  const { container } = render(
    <StoryBody
      text={{
        body: "",
        markdown: [
          "## The dates",
          "",
          "A **four-day** event, {1 + 1} <script>alert(1)</script>",
          "",
          "[Trap](javascript:alert(1)) [Story](/sport/other)",
          "",
          "![x](https://elsewhere.example.test/x.png)",
        ].join("\n"),
      }}
    />
  );
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
    "The dates"
  );
  expect(container.querySelector("strong")?.textContent).toBe("four-day");
  expect(container.textContent).toContain("{1 + 1}");
  expect(container.querySelector("script, img")).toBeNull();
  expect(screen.getByRole("link", { name: "Story" }).getAttribute("href")).toBe(
    "/sport/other"
  );
  expect(container.innerHTML).not.toContain("javascript:");
});

it("leaves out a link that has a sign-in in it", () => {
  const { container } = render(
    <StoryBody
      text={{
        body: "",
        markdown:
          "[One](https://name:word@example.test/) [Two](//name@example.test/) https://name:word@example.test/",
      }}
    />
  );
  expect(container.textContent).toContain("One");
  expect(container.querySelector("a")).toBeNull();
});

it("makes links only of the addresses the CMS does", () => {
  const { container } = render(
    <StoryBody
      text={{
        body: "",
        markdown:
          "[a](//elsewhere.example.test/) [b](irc://example.test/) [c](xmpp:a@example.test) [d](http://[) [e](mailto:news@example.test) [f](#dates)",
      }}
    />
  );
  expect(
    [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))
  ).toEqual(["mailto:news@example.test", "#dates"]);
  expect(container.textContent).toContain("a b c d e f");
});
