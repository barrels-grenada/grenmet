import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import NotFound from "./not-found";

// Button asChild around a Link: the action must be a link, styled as a button.
it("offers a real link to the first page", () => {
  render(<NotFound />);
  expect(
    screen
      .getByRole("link", { name: "Go to the first page" })
      .getAttribute("href")
  ).toBe("/");
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});
