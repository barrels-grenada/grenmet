import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { fetchSatelliteLatest } from "@/lib/satellite";
import SeaConditionsPage from "./page";

vi.mock("@/lib/satellite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/satellite")>()),
  fetchSatelliteLatest: vi.fn(async () => ({ images: [], status: "ok" })),
}));

/** The wave-height cell of a sea-state row, as the table shows it in both systems. */
function heightCell(description: string) {
  const row = screen.getByRole("row", {
    name: new RegExp(`^${description}`, "u"),
  });
  return within(row).getAllByRole("cell")[1];
}

const TO_COME = "A wave map will appear here once its feed is connected.";
const FAULT = /The wave map cannot be retrieved right now/u;

it("speaks of a feed to come when the list was read and is empty", async () => {
  render(await SeaConditionsPage());
  expect(screen.getByRole("status")).toHaveTextContent(TO_COME);
  expect(screen.queryByText(FAULT)).not.toBeInTheDocument();
});

it("speaks of now when the list could not be read, or its map is too old", async () => {
  vi.mocked(fetchSatelliteLatest).mockResolvedValueOnce({
    images: [],
    status: "unavailable",
  });
  const { unmount } = render(await SeaConditionsPage());
  expect(screen.getByRole("status")).toHaveTextContent(FAULT);
  expect(screen.queryByText(TO_COME)).not.toBeInTheDocument();
  unmount();
  vi.mocked(fetchSatelliteLatest).mockResolvedValueOnce({
    images: [
      {
        attribution: "ECMWF",
        height: 1200,
        id: 5,
        image_url: "/api/v1/wxwatch/public/images/5",
        media_type: "image/png",
        observed_at: "2026-01-01T00:00:00Z",
        product: "medium-swh-mwd.png",
        source: "ECMWF",
        title: "medium-swh-mwd",
        width: 2000,
      },
    ],
    status: "ok",
  });
  render(await SeaConditionsPage());
  expect(screen.getByRole("status")).toHaveTextContent(FAULT);
});

it("shows each wave-height band in metres and in feet", async () => {
  render(await SeaConditionsPage());
  const metric = (description: string) =>
    heightCell(description)?.querySelector('[data-units-only="metric"]')
      ?.textContent;
  const imperial = (description: string) =>
    heightCell(description)?.querySelector('[data-units-only="imperial"]')
      ?.textContent;

  expect(metric("Smooth")).toBe("Under 0.5 m");
  expect(metric("Slight")).toBe("0.5–1.25 m");
  expect(metric("Moderate")).toBe("1.25–2.5 m");
  expect(metric("Rough")).toBe("2.5–4 m");
  expect(metric("Very rough")).toBe("Over 4 m");

  expect(imperial("Smooth")).toBe("Under 1.64 ft");
  expect(imperial("Slight")).toBe("1.64–4.1 ft");
  expect(imperial("Moderate")).toBe("4.1–8.2 ft");
  expect(imperial("Very rough")).toBe("Over 13.12 ft");
});
