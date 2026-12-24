import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { CopyNotice } from "./copy-notice";

const LOOK_AT =
  "This is a copy with a new number. The original does not change. Times that were over are empty. Check the level, areas, times and text.";

it("says what a copy of a real warning is, and what makes it real", () => {
  render(<CopyNotice status="Draft" />);
  expect(screen.getByRole("status")).toHaveTextContent(
    `${LOOK_AT} Its status is Draft: Actual makes it a real warning.`
  );
});

it.each(["Exercise", "Test"] as const)(
  "says nothing of Draft for a copy that stays %s",
  (status) => {
    render(<CopyNotice status={status} />);
    expect(screen.getByRole("status").textContent).toBe(LOOK_AT);
  }
);
