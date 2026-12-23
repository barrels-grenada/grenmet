import type { WeatherImage } from "@barrelsgd/api-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapInfo, CapPublicAlert, CapSeverity } from "@/lib/cap-api";

const loadAlerts = vi.fn();
const loadImagery = vi.fn();
vi.mock("./home-loaders", () => ({
  loadAlerts: () => loadAlerts(),
  loadImagery: () => loadImagery(),
}));
vi.mock("@/lib/env", () => ({ getCapDeskUrl: () => "https://desk.example" }));

import { AlertsPanel } from "./alerts-panel";
import { ImageryPanel } from "./imagery-panel";

const NOW = new Date("2026-12-23T12:00:00Z");
const LATER = "2026-12-23T18:00:00Z";
const EARLIER = "2026-12-23T06:00:00Z";
const ALL_CLEAR = /all.clear/iu;
const UNKNOWN = /unknown/iu;

function part(severity: CapSeverity, headline: string, expires = LATER) {
  return { expires, headline, severity } as CapInfo;
}

function warning(name: string, ...info: CapInfo[]) {
  return {
    id: name,
    identifier: name,
    info,
    sent: "2026-12-23T11:00:00Z",
  } as CapPublicAlert;
}

function inEffect(...alerts: CapPublicAlert[]) {
  loadAlerts.mockResolvedValue({ data: { data: alerts }, ok: true });
}

const rows = () =>
  screen.getAllByRole("listitem").map((row) => row.textContent ?? "");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  loadAlerts.mockReset();
  loadImagery.mockReset();
});

describe("AlertsPanel", () => {
  it("never reads as an all-clear when no warning is in effect", async () => {
    inEffect();
    const { container } = render(await AlertsPanel({}));
    expect(container).toHaveTextContent(
      "No warning in effect. Green alerts are not in this list: open GMS alerts."
    );
    expect(container).not.toHaveTextContent(ALL_CLEAR);
    expect(
      screen.getByRole("link", { name: "open GMS alerts" })
    ).toHaveAttribute("href", "/wxproducts/alerts");
  });

  it("says that the feed is unavailable, not that nothing is in effect", async () => {
    loadAlerts.mockResolvedValue({
      message: "CAP feed unavailable",
      ok: false,
    });
    const { container } = render(await AlertsPanel({}));
    expect(container).toHaveTextContent("CAP feed unavailable");
    expect(container).not.toHaveTextContent("No warning in effect");
  });

  it("puts the highest level first and names the highest one that is not shown", async () => {
    // The feed sends the newest first: the red one is the oldest of six.
    inEffect(
      warning("w1", part("Minor", "Haze")),
      warning("w2", part("Moderate", "Showers")),
      warning("w3", part("Moderate", "Swells")),
      warning("w4", part("Severe", "Flood")),
      warning("w5", part("Moderate", "Wind")),
      warning("w6", part("Extreme", "Hurricane"))
    );
    render(await AlertsPanel({}));
    const [first, second, third, fourth, rest] =
      screen.getAllByRole("listitem");
    expect(rows()).toHaveLength(5);
    expect(first).toHaveTextContent("Hurricane");
    expect(second).toHaveTextContent("Flood");
    expect(third).toHaveTextContent("Showers");
    expect(fourth).toHaveTextContent("Swells");
    expect(rest).toHaveTextContent("And 2 morehighest level:Moderate");
    expect(
      within(rest as HTMLElement).getByRole("link", { name: "And 2 more" })
    ).toHaveAttribute("href", "https://desk.example/");
  });

  it("has no line about more when all of them are shown", async () => {
    inEffect(warning("w1", part("Moderate", "Showers")));
    render(await AlertsPanel({}));
    expect(rows()).toHaveLength(1);
    expect(screen.queryByText("highest level:")).toBeNull();
  });

  it("lets the most severe part that is still open speak for a warning", async () => {
    inEffect(
      warning("w1", part("Moderate", "Showers")),
      warning(
        "w2",
        part("Extreme", "Red until six", EARLIER),
        part("Minor", "Green in the north"),
        part("Severe", "Orange in the south")
      )
    );
    render(await AlertsPanel({}));
    const [first] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Orange in the south");
    expect(first).toHaveTextContent("Severe");
    expect(first).not.toHaveTextContent("Red until six");
  });

  it("keeps a warning without a level in the list, last", async () => {
    inEffect(
      warning("w1"),
      warning("w2", part("Unknown", "No level given")),
      warning("w3", part("Minor", "Haze"))
    );
    render(await AlertsPanel({}));
    expect(rows()[0]).toContain("Haze");
    expect(rows()).toHaveLength(3);
  });
});

describe("ImageryPanel", () => {
  const image = {
    id: "i-1",
    observationTime: "2026-12-23T11:00:00Z",
    source: "goes",
    storagePath: "goes/2026-12-23-11.png",
  } as unknown as WeatherImage;
  const group = (first: WeatherImage | null) => ({
    source: "goes",
    synopticImages: { 0: first, 3: null },
  });

  it.each([
    ["no source has sent anything", [], "Latest satellite and model frames"],
    ["no slot has a picture", [group(null)], "0 of 8 synoptic slots captured"],
  ])("does not say unknown when %s", async (_, data, words) => {
    loadImagery.mockResolvedValue({ data, ok: true });
    const { container } = render(await ImageryPanel({}));
    expect(container).toHaveTextContent(words);
    expect(container).not.toHaveTextContent(UNKNOWN);
    expect(container).not.toHaveTextContent("0 of 0");
  });

  it("says how old the newest picture is", async () => {
    loadImagery.mockResolvedValue({ data: [group(image)], ok: true });
    const { container } = render(await ImageryPanel({}));
    expect(container).toHaveTextContent(
      "1 of 8 synoptic slots captured, latest 1 h ago"
    );
  });
});
