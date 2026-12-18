import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchEarthquakes = vi.fn();
const fetchNaturalEvents = vi.fn();
const fetchSpaceWeather = vi.fn();
vi.mock("@/lib/hazard-feeds", () => ({
  fetchEarthquakes: () => fetchEarthquakes(),
  fetchNaturalEvents: () => fetchNaturalEvents(),
  fetchSpaceWeather: () => fetchSpaceWeather(),
}));

import {
  EarthquakeList,
  earthquakeRows,
  NaturalEventList,
  naturalEventRows,
  SpaceWeatherPanel,
  scaleLabel,
} from "@/components/pages/hazard-feeds";

const RX_1 = /USGS event page/u;
const RX_2 = /US Geological Survey/u;
const RX_3 = /Not a GMS product/u;
const RX_4 = /not a GMS warning/u;
const RX_5 = /No earthquake of magnitude 4 or above/u;
const RX_6 = /not available/u;
const RX_7 = /older than usual/u;
const RX_8 = /NASA EONET event page/u;
const RX_9 = /lists no natural/u;
const RX_10 = /ALTK06|Geomagnetic K-index/u;
const RX_11 = /no space weather alert/u;

const provenance = {
  source: "USGS",
  fetched_at: "2026-12-18T14:00:00Z",
  status: "external",
};

const quakes = (over: Record<string, unknown> = {}) => ({
  available: true,
  radius_km: 500,
  min_magnitude: 4,
  provenance,
  attribution: "Earthquake data: US Geological Survey",
  is_gms_product: false,
  stale: false,
  events: [
    {
      id: "us1",
      time: "2026-12-18T14:24:00Z",
      magnitude: 4.6,
      place: "45 km N of Tobago",
      lat: 11,
      lon: -61,
      depth_km: 35.2,
      distance_km: 120.4,
      url: "https://earthquake.usgs.gov/earthquakes/eventpage/us1",
      tsunami: false,
    },
    {
      id: "us2",
      time: "2026-12-10T01:00:00Z",
      magnitude: 4.1,
      place: null,
      lat: 12,
      lon: -62,
      depth_km: null,
      distance_km: 80,
      url: null,
      tsunami: false,
    },
  ],
  ...over,
});

const natural = (over: Record<string, unknown> = {}) => ({
  available: true,
  radius_km: 1000,
  provenance,
  attribution: "NASA EONET",
  is_gms_product: false,
  stale: false,
  events: [
    {
      id: "EONET_1",
      title: "Kick 'em Jenny",
      category: "volcanoes",
      category_title: "Volcanoes",
      time: "2026-12-17T12:00:00Z",
      lat: 12.3,
      lon: -61.6,
      distance_km: 25,
      closed_at: null,
      url: "https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1",
    },
  ],
  ...over,
});

const space = (over: Record<string, unknown> = {}) => ({
  available: true,
  provenance,
  attribution: "NOAA Space Weather Prediction Center",
  source_url: "https://www.swpc.noaa.gov/",
  is_gms_product: false,
  stale: false,
  geomagnetic: { scale: 2, text: "Moderate" },
  solar_radiation: { scale: 0, text: null },
  radio_blackout: null,
  alerts: [
    {
      id: "a1",
      product_id: "ALTK06",
      issued_at: "2026-12-18T12:00:00Z",
      headline: "ALERT: Geomagnetic K-index of 6",
      message: "Threshold Reached\n<script>x</script>",
    },
  ],
  ...over,
});

beforeEach(() => {
  fetchEarthquakes.mockReset();
  fetchNaturalEvents.mockReset();
  fetchSpaceWeather.mockReset();
});

describe("earthquakeRows", () => {
  it("lists newest first in Grenada time and never turns a missing depth into zero", () => {
    const rows = earthquakeRows(quakes().events);
    expect(rows[0]?.slice(0, 5)).toEqual([
      "18 Dec 2026 at 10:24 a.m. AST",
      "M 4.6",
      "45 km N of Tobago",
      "35 km",
      "120 km",
    ]);
    expect(rows[1]?.slice(2, 4)).toEqual(["Not reported", "Not reported"]);
  });
});

describe("EarthquakeList", () => {
  it("shows the table, the USGS link, the credit and the not-a-GMS-product label", async () => {
    fetchEarthquakes.mockResolvedValue({ status: "ok", data: quakes() });
    render(await EarthquakeList());
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Earthquakes near Grenada",
      })
    ).toBeTruthy();
    expect(screen.getAllByText("M 4.6").length).toBeGreaterThan(0);
    const link = screen.getAllByRole("link", { name: RX_1 })[0];
    expect(link?.getAttribute("href")).toBe(
      "https://earthquake.usgs.gov/earthquakes/eventpage/us1"
    );
    expect(link?.getAttribute("rel")).toContain("noopener");
    expect(screen.getAllByText(RX_2).length).toBeGreaterThan(
      0
    );
    expect(screen.getAllByText(RX_3).length).toBeGreaterThan(0);
    expect(screen.getAllByText(RX_4).length).toBeGreaterThan(0);
  });

  it("says a quiet window is quiet, not broken", async () => {
    fetchEarthquakes.mockResolvedValue({
      status: "ok",
      data: quakes({ events: [] }),
    });
    render(await EarthquakeList());
    expect(screen.getByRole("status").textContent).toMatch(
      RX_5
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says the feed is unavailable when it is off or unreachable", async () => {
    fetchEarthquakes.mockResolvedValue({ status: "unavailable" });
    render(await EarthquakeList());
    expect(screen.getByRole("status").textContent).toMatch(RX_6);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("warns in words when the list is stale", async () => {
    fetchEarthquakes.mockResolvedValue({
      status: "ok",
      data: quakes({ stale: true }),
    });
    render(await EarthquakeList());
    expect(screen.getByText(RX_7)).toBeTruthy();
  });
});

describe("NaturalEventList", () => {
  it("lists events with status in words and the NASA link", async () => {
    fetchNaturalEvents.mockResolvedValue({ status: "ok", data: natural() });
    render(await NaturalEventList());
    expect(naturalEventRows(natural().events)[0]?.[4]).toBe("Open");
    expect(screen.getAllByText("Kick 'em Jenny").length).toBeGreaterThan(0);
    expect(
      screen
        .getAllByRole("link", { name: RX_8 })[0]
        ?.getAttribute("href")
    ).toBe("https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1");
    expect(screen.getAllByText(RX_3).length).toBeGreaterThan(0);
  });

  it("handles the empty and unavailable states", async () => {
    fetchNaturalEvents.mockResolvedValue({
      status: "ok",
      data: natural({ events: [] }),
    });
    const { unmount } = render(await NaturalEventList());
    expect(screen.getByRole("status").textContent).toMatch(RX_9);
    unmount();
    fetchNaturalEvents.mockResolvedValue({ status: "unavailable" });
    render(await NaturalEventList());
    expect(screen.getByRole("status").textContent).toMatch(RX_6);
  });
});

describe("SpaceWeatherPanel", () => {
  it("shows scales as words and numbers, and alerts as plain text", async () => {
    fetchSpaceWeather.mockResolvedValue({ status: "ok", data: space() });
    const { container } = render(await SpaceWeatherPanel());
    expect(scaleLabel("G", space().geomagnetic)).toBe("G2 · Moderate");
    expect(scaleLabel("S", space().solar_radiation)).toBe("S0 · None");
    expect(scaleLabel("R", null)).toBe("Not reported");
    const table = screen.getAllByRole("table")[0];
    expect(table).toBeTruthy();
    expect(
      within(table as HTMLElement).getAllByText("G2 · Moderate").length
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(RX_10).length).toBe(1);
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getAllByText(RX_3).length).toBeGreaterThan(0);
  });

  it("handles no alerts and an unavailable feed", async () => {
    fetchSpaceWeather.mockResolvedValue({
      status: "ok",
      data: space({ alerts: [] }),
    });
    const { unmount } = render(await SpaceWeatherPanel());
    expect(screen.getByText(RX_11)).toBeTruthy();
    unmount();
    fetchSpaceWeather.mockResolvedValue({ status: "unavailable" });
    render(await SpaceWeatherPanel());
    expect(screen.getByRole("status").textContent).toMatch(RX_6);
  });
});
