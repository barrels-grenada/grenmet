import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import RouteError from "./error";
import NotFound from "./not-found";

afterEach(cleanup);

it("gives the home link a 44 px minimum height", () => {
  render(<NotFound />);
  expect(
    screen.getByRole("link", { name: "Back to the home page" })
  ).toHaveClass("min-h-11");
});

it("gives the retry button a 44 px minimum height", () => {
  render(<RouteError error={new Error("Could not load")} retry={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Try again" })).toHaveClass(
    "min-h-11"
  );
});
