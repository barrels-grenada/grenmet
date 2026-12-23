import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MarinePage from "./page";

vi.mock("@/lib/satellite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/satellite")>()),
  fetchSatelliteLatest: vi.fn(async () => ({ images: [], status: "ok" })),
}));
vi.mock("@/lib/products", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/products")>()),
  fetchPublishedProducts: vi.fn(async () => ({ products: [], status: "ok" })),
}));
vi.mock("@/lib/almanac", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/almanac")>()),
  fetchPublicTides: vi.fn(async () => ({ status: "unavailable" })),
}));

it("opens with the sea today, then only pages that have content", async () => {
  render(await MarinePage());
  expect(
    screen.getByText("No Marine Forecast is in force right now", {
      exact: false,
    })
  ).toBeInTheDocument();
  const headings = screen.getAllByRole("heading", { level: 2 });
  expect(headings[0]).toHaveTextContent("Forecasts and safety");
  expect(headings[1]).toHaveTextContent("Who this is for");
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/marine/forecast",
    "/marine/small-craft",
    "/marine/tides",
    "/marine/safety",
  ]);
});
