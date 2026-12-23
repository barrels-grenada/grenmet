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
const TOMORROW = "2026-12-24T12:00:00Z";
/** 10:00 in Grenada. */
const TEN = "2026-12-23T14:00:00Z";
const ALL_CLEAR = /all.clear/iu;
const UNKNOWN = /unknown/iu;

function part(
  severity: CapSeverity,
  headline: string,
  expires = LATER,
  effective?: string
) {
  return { effective, expires, headline, severity } as CapInfo;
}

/** A part that starts in the afternoon, at 14:00 in Grenada unless said otherwise. */
const coming = (severity: CapSeverity, headline: string, start = LATER) =>
  part(severity, headline, TOMORROW, start);

/** The same part in an update that declares its area clear. */
const cleared = (info: CapInfo): CapInfo => ({
  ...info,
  response_types: ["AllClear"],
});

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
      "No warning in effect at 12:00Z · 08:00 AST. Green alerts are not in this list: open GMS alerts."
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

  it("gives no line to a warning that is over, although the feed still has it", async () => {
    const orange = ["w2", "w3", "w4", "w5"].map((name) =>
      warning(name, part("Severe", `Flood ${name}`))
    );
    inEffect(
      warning("w1", part("Extreme", "Red until six", EARLIER)),
      ...orange
    );
    const { container } = render(await AlertsPanel({}));
    expect(rows()).toHaveLength(4);
    expect(container).not.toHaveTextContent("Red until six");
    expect(container).not.toHaveTextContent("more");
  });

  it("says that no warning is in effect when all of them are over", async () => {
    inEffect(warning("w1", part("Severe", "Flood until six", EARLIER)));
    const { container } = render(await AlertsPanel({}));
    expect(container).toHaveTextContent("No warning in effect at 12:00Z");
    expect(container).not.toHaveTextContent("Flood until six");
  });

  it("puts a warning that starts later after those in effect, with its start", async () => {
    inEffect(
      warning("w1", coming("Extreme", "Hurricane")),
      warning("w2", part("Minor", "Haze"))
    );
    render(await AlertsPanel({}));
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Haze");
    expect(first).not.toHaveTextContent("Starts");
    expect(second).toHaveTextContent("HurricaneStarts Wed 14:00 ASTCAP alert");
    expect(second).toHaveTextContent("Extreme");
  });

  it("does not hide the only warning because it starts later", async () => {
    inEffect(
      warning("w1", part("Severe", "Flood", "2026-12-25T12:00:00Z", TOMORROW))
    );
    const { container } = render(await AlertsPanel({}));
    expect(rows()[0]).toContain("FloodStarts Thu 08:00 AST");
    expect(container).not.toHaveTextContent("No warning in effect");
  });

  it.each([
    [
      "before it starts",
      [
        coming("Extreme", "Red from two"),
        coming("Moderate", "Yellow from ten", TEN),
      ],
      "Yellow from tenStarts Wed 10:00 AST. Next part starts Wed 14:00 AST, up to Extreme",
      "Moderate",
    ],
    [
      "with two parts that start together",
      [
        coming("Moderate", "Yellow in the north", TEN),
        coming("Severe", "Orange in the south", TEN),
      ],
      "Orange in the southStarts Wed 10:00 ASTCAP alert",
      "Severe",
    ],
    [
      "in effect",
      [
        coming("Extreme", "Red from two"),
        coming("Severe", "Orange from ten", TEN),
        part("Moderate", "Yellow now"),
      ],
      "Yellow nowNext part starts Wed 10:00 AST, up to Extreme",
      "Moderate",
    ],
    [
      "with a higher level that ends before the next part starts",
      [
        part("Extreme", "Red until noon", "2026-12-23T16:00:00Z"),
        part("Moderate", "Yellow all day", TOMORROW),
        coming("Severe", "Orange from two"),
      ],
      "Red until noonNext part starts Wed 14:00 AST, up to Severe",
      "Extreme",
    ],
    [
      "with a higher level that goes on after the next part starts",
      [
        part("Extreme", "Red until evening", "2026-12-23T22:00:00Z"),
        coming("Moderate", "Yellow from two"),
      ],
      "Red until eveningNext part starts Wed 14:00 AST, up to Extreme",
      "Extreme",
    ],
    [
      "before it starts, with a first part that goes on",
      [
        part("Severe", "Orange from ten", TOMORROW, TEN),
        coming("Moderate", "Yellow from two"),
      ],
      "Orange from tenStarts Wed 10:00 AST. Next part starts Wed 14:00 AST, up to Severe",
      "Severe",
    ],
    [
      "with a lower level to come",
      [part("Severe", "Swells"), coming("Minor", "Swells ease")],
      "SwellsNext part starts Wed 14:00 AST, up to Minor",
      "Severe",
    ],
  ])(
    "says when the next part of a warning starts and how high it can go, %s",
    async (_, info, words, level) => {
      inEffect(warning("w1", ...info));
      render(await AlertsPanel({}));
      const [row] = rows();
      expect(row).toContain(words);
      expect(row).toContain(`CAP alert${level}`);
    }
  );

  it("lets a part that is declared clear set no level, now or later", async () => {
    inEffect(
      warning(
        "w1",
        cleared(part("Extreme", "Cleared in the north")),
        part("Moderate", "Showers in the south"),
        cleared(coming("Severe", "Cleared from two"))
      ),
      warning("w2", part("Severe", "Flood"))
    );
    render(await AlertsPanel({}));
    const [first, second] = rows();
    expect(first).toContain("Flood");
    expect(second).toContain("Showers in the south");
    expect(second).toContain("CAP alertModerate");
    expect(second).not.toContain("Next part");
  });

  it("gives no line to a warning that is declared clear in all its parts", async () => {
    inEffect(warning("w1", cleared(part("Severe", "Flood is over"))));
    const { container } = render(await AlertsPanel({}));
    expect(container).toHaveTextContent("No warning in effect at 12:00Z");
    expect(container).not.toHaveTextContent("Flood is over");
    expect(container).not.toHaveTextContent(ALL_CLEAR);
  });

  it("counts a level that is still to come among those not shown", async () => {
    const shown = ["w1", "w2", "w3", "w4"].map((name) =>
      warning(name, part("Severe", `Flood ${name}`))
    );
    inEffect(
      ...shown,
      warning(
        "w5",
        part("Minor", "Haze"),
        coming("Severe", "Orange"),
        cleared(part("Extreme", "Red is over"))
      )
    );
    render(await AlertsPanel({}));
    // The part that is over does not lift its warning to the top either.
    expect(rows()[0]).toContain("Flood w1");
    expect(rows()[4]).toBe("And 1 morehighest level:Severe");
  });

  it("takes a time that cannot be read neither as an end nor as a start", async () => {
    inEffect(warning("w1", part("Severe", "Flood", "soon", "later")));
    render(await AlertsPanel({}));
    expect(rows()[0]).toContain("Flood");
    expect(rows()[0]).not.toContain("Starts");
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
