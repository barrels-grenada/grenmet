import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import RouteError from "./error";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

it("offers the public warnings when the page cannot be loaded", () => {
  render(<RouteError error={new Error("down")} retry={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Read the public warnings" })
  ).toHaveAttribute("href", "https://weather.barrels.gd/alerts");
});
