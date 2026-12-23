import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import MarinePage from "./page";

it("opens with forecasts and safety links before the audience description", () => {
  render(<MarinePage />);
  const headings = screen.getAllByRole("heading", { level: 2 });
  expect(headings[0]).toHaveTextContent("Forecasts and safety");
  expect(headings[1]).toHaveTextContent("Who this is for");
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/marine/forecast",
    "/marine/coastal",
    "/marine/wave-swell",
    "/marine/small-craft",
    "/marine/tides",
    "/marine/safety",
  ]);
});
