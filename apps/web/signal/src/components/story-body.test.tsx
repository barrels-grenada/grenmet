import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { StoryBody } from "./story-body";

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
