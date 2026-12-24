import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WeatherNow } from "@/components/home/weather-now";
import type { HomeContent } from "@/lib/cms";
import { fetchHomeContent } from "@/lib/cms";
import { fetchSatelliteLatest } from "@/lib/satellite";

vi.mock("@/lib/satellite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/satellite")>()),
  fetchSatelliteLatest: vi.fn(),
}));

vi.mock("@/lib/cms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cms")>();
  const fetchHome = vi.fn();
  return {
    ...actual,
    fetchHomeContent: fetchHome,
    isSectionHidden: async (key: string) =>
      ((await fetchHome()) as HomeContent).settings.hiddenSections.includes(
        key
      ),
  };
});
// The posts below are of 28 October; without an end time a post is live for three days.
beforeEach(() => {
  vi.setSystemTime(new Date("2026-10-28T19:00:00Z"));
  vi.mocked(fetchSatelliteLatest).mockResolvedValue({
    images: [],
    status: "unavailable",
  });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.clearAllMocks();
});

const MORNING = /Morning briefing/u;
const POSTED_AT_1005 = /at 10:05 a\.m\./u;
const SYNOPSIS = /synopsis/iu;

function home(overrides: Partial<HomeContent> = {}): HomeContent {
  const none = { status: "ok" as const, articles: [] };
  return {
    deskUpdates: none,
    stories: none,
    questions: { status: "ok", questions: [] },
    reportNotes: { status: "ok", articles: [] },
    livePosts: { status: "ok", posts: [] },
    weatherNow: null,
    discover: null,
    settings: {
      discoverCards: [],
      hiddenSections: [],
      sectionCopy: {},
      exploreReading: {},
    },
    ...overrides,
  };
}

it("uses the forecaster's current note and its alert link", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({
      weatherNow: {
        note: {
          text: "A flood watch is in effect for the north.",
          postedAt: "2026-09-29T14:05:00Z",
          expiresAt: "2026-09-29T16:00:00Z",
          alertUrl: "https://weather.gd/alerts/1",
        },
      },
    })
  );
  render(await WeatherNow());
  expect(
    screen.getByText("A flood watch is in effect for the north.")
  ).toBeInTheDocument();
  // Dated, in Grenada time (14:05 UTC is 10:05 a.m. AST), never a bare clock time.
  expect(screen.getByText(POSTED_AT_1005)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Read the alert" })).toHaveAttribute(
    "href",
    "https://weather.gd/alerts/1"
  );
});

it("is a blog column: no issued weather data when there is no note", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home());
  render(await WeatherNow());
  expect(
    screen.getByText("No note from the duty forecaster right now.")
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: SYNOPSIS })
  ).not.toBeInTheDocument();
});

it("does not link to the interactive map, which is only planned", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home());
  render(await WeatherNow());
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).not.toContain(
    "/weather/map"
  );
});

it("switches the panel between tabs, each linking to its full page", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home());
  render(await WeatherNow());
  expect(screen.getByRole("tab", { name: "Satellite" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "Satellite imagery is not available right now."
  );
  expect(
    screen.getByRole("link", { name: "Open the full satellite page" })
  ).toHaveAttribute("href", "/weather/satellite");
  // No Radar tab until a radar feed exists (owner, 1 Nov 2026).
  expect(screen.queryByRole("tab", { name: "Radar" })).not.toBeInTheDocument();
  // One equal column per tab, so five tabs fill the row with no empty slot,
  // centred from `sm` up (owner, 8 Nov 2026).
  const tablist = screen.getByRole("tablist", { name: "Weather now" });
  expect(screen.getAllByRole("tab")).toHaveLength(5);
  expect(tablist).toHaveClass("grid-flow-col", "auto-cols-fr", "sm:mx-auto");
  expect(tablist).not.toHaveClass("grid-cols-6");
  fireEvent.click(screen.getByRole("tab", { name: "Wind" }));
  expect(
    screen.getByRole("link", { name: "Open the full wind page" })
  ).toHaveAttribute("href", "/weather/satellite#wind");
  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "No videos posted yet."
  );
  expect(
    screen.getByRole("link", { name: "Open the full video page" })
  ).toHaveAttribute("href", "/weather/video");
});

it("stays off the page when editors hide it", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({
      settings: {
        discoverCards: [],
        hiddenSections: ["weather-now"],
        sectionCopy: {},
        exploreReading: {},
      },
    })
  );
  expect(await WeatherNow()).toBeNull();
});

const post = (
  id: string,
  kind: "update" | "video" | "audio",
  title: string,
  mediaUrl: string | null = null
) => ({
  id,
  kind,
  title,
  text: null,
  mediaUrl,
  publishedAt: "2026-10-28T16:00:00Z",
  expiresAt: null,
});

it("keeps quick updates under the note and plays video in the panel on request", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({
      livePosts: {
        status: "ok",
        posts: [
          post("1", "update", "Showers easing in the south"),
          post("2", "video", "Midday briefing", "https://youtu.be/dQw4w9WgXcQ"),
          post(
            "3",
            "video",
            "Morning briefing",
            "https://youtu.be/abcdefghijk"
          ),
          post("4", "video", "Bad link", "https://evil.test/v"),
        ],
      },
    })
  );
  const { container } = render(await WeatherNow());
  expect(
    screen.getByRole("region", { name: "Live from GMS" })
  ).toHaveTextContent("Showers easing in the south");
  // The panel opens on Video (the first tab with content) with a play
  // button; the provider's frame loads only on request.
  expect(screen.getByRole("tab", { name: "Video" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  expect(container.querySelector("iframe")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Play: Midday briefing" })
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("tab", { name: "Video" }));
  expect(screen.getByRole("tab", { name: "Video" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  expect(screen.getByTitle("Midday briefing")).toHaveAttribute(
    "src",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
  );
  // The player opens the item on YouTube itself; no separate provider link.
  expect(
    screen.queryByRole("link", { name: "Open on YouTube" })
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: MORNING }));
  expect(screen.getByTitle("Morning briefing")).toBeInTheDocument();
  expect(screen.queryByText("Bad link")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("tab", { name: "Audio" }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "No audio posted yet."
  );
  expect(container.querySelector("iframe")).toBeNull();
});

it("shows a forecaster's note under the imagery tab it belongs to, not beside the note", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({
      livePosts: {
        status: "ok",
        posts: [
          {
            id: "1",
            kind: "satellite",
            title: "Cloud band moving in",
            text: "A band of cloud reaches Grenada this evening.",
            mediaUrl: null,
            publishedAt: "2026-10-28T18:30:00Z",
            expiresAt: null,
          },
          {
            id: "2",
            kind: "wind",
            title: "Gusty at the airport",
            text: "Gusts to 25 mph.",
            mediaUrl: null,
            publishedAt: "2026-10-28T18:40:00Z",
            expiresAt: null,
          },
        ],
      },
    })
  );
  render(await WeatherNow());
  // Satellite is the open tab, so its note shows and the wind note does not.
  expect(screen.getByText("Cloud band moving in")).toBeInTheDocument();
  expect(screen.queryByText("Gusty at the airport")).not.toBeInTheDocument();
  // No update post: the section still shows, with its empty state.
  expect(
    screen.getByRole("region", { name: "Live from GMS" })
  ).toHaveTextContent("No live updates from GMS right now.");
  fireEvent.click(screen.getByRole("tab", { name: "Wind" }));
  expect(screen.getByText("Gusty at the airport")).toBeInTheDocument();
  expect(screen.queryByText("Cloud band moving in")).not.toBeInTheDocument();
});

it("shows a live post's link, building a GMS address from its id", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({
      livePosts: {
        status: "ok",
        posts: [
          {
            id: "1",
            kind: "update",
            title: "Evening forecast is out",
            text: "Showers late tonight.",
            mediaUrl: null,
            publishedAt: "2026-10-28T18:30:00Z",
            expiresAt: null,
            relatedLinks: [
              {
                title: "Read the forecast",
                category: "forecast",
                url: "http://localhost:3003/weather/issued/0b3c6f1e-1111-4a2b-9c3d-222233334444",
                type: "product",
                ref: "0b3c6f1e-1111-4a2b-9c3d-222233334444",
                isMain: false,
              },
            ],
          },
          {
            id: "2",
            kind: "satellite",
            title: "Cloud band moving in",
            text: "Reaches Grenada this evening.",
            mediaUrl: null,
            publishedAt: "2026-10-28T18:35:00Z",
            expiresAt: null,
            relatedLinks: [
              {
                title: "Satellite page",
                category: "article",
                url: "/weather/satellite",
                type: "page",
                ref: "/weather/satellite",
                isMain: true,
              },
            ],
          },
        ],
      },
    })
  );
  render(await WeatherNow());
  expect(
    screen.getByRole("link", { name: "Read the forecast" })
  ).toHaveAttribute(
    "href",
    "/weather/issued/0b3c6f1e-1111-4a2b-9c3d-222233334444"
  );
  // The satellite note is under the open Satellite tab, with its own link.
  expect(screen.getByRole("link", { name: "Satellite page" })).toHaveAttribute(
    "href",
    "/weather/satellite"
  );
});

it("says when the live feed cannot be read, and keeps the section", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({ livePosts: { status: "unavailable", posts: [] } })
  );
  render(await WeatherNow());
  expect(
    screen.getByRole("region", { name: "Live from GMS" })
  ).toHaveTextContent("Live updates cannot be retrieved right now.");
});

const picture = (id: number, title: string, source: string, width = 900) => ({
  attribution: source,
  id,
  image_url: `/api/v1/wxwatch/public/images/${id}`,
  media_type: "image/png",
  height: 540,
  observed_at: "2026-10-28T18:00:00Z",
  product: `${title}.png`,
  source,
  title,
  width,
});

it("shows pictures, never figures: satellite views, then the wind and wave maps", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home());
  vi.mocked(fetchSatelliteLatest).mockResolvedValue({
    images: [
      picture(1, "GOES19-ABI-taw-Dust-900x540", "NOAA/NESDIS GOES-19"),
      picture(2, "GOES19-ABI-taw-GEOCOLOR-900x540", "NOAA/NESDIS GOES-19"),
      picture(3, "GOES19-ABI-taw-13-7200x4320", "NOAA/NESDIS GOES-19", 7200),
      picture(4, "medium-wind-10m", "ECMWF", 2000),
      picture(5, "medium-swh-mwd", "ECMWF", 2000),
    ],
    status: "ok",
  });
  render(await WeatherNow());
  const shown = () =>
    screen.getAllByRole("img").map((image) => image.getAttribute("src"));
  // Clouds first; the 20 MB original is never drawn here.
  expect(shown()).toEqual(["/api/satellite/2", "/api/satellite/1"]);
  fireEvent.click(screen.getByRole("tab", { name: "Wind" }));
  expect(shown()).toEqual(["/api/satellite/4"]);
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "Computer model, not an official GMS forecast"
  );
  fireEvent.click(screen.getByRole("tab", { name: "Seas" }));
  expect(shown()).toEqual(["/api/satellite/5"]);
});

const TABS_WITHOUT_PICTURE = [
  [
    "Satellite",
    "Satellite pictures will appear here once their feed is connected.",
    "Satellite imagery is not available right now.",
  ],
  [
    "Wind",
    "A wind map will appear here once its feed is connected.",
    "Wind across Grenada is not available right now.",
  ],
  [
    "Seas",
    "A wave map will appear here once its feed is connected.",
    "Sea conditions are not available right now.",
  ],
] as const;

it.each(TABS_WITHOUT_PICTURE)(
  "%s: a list that was read and is empty speaks of a feed to come",
  async (name, toCome, fault) => {
    vi.mocked(fetchHomeContent).mockResolvedValue(home());
    vi.mocked(fetchSatelliteLatest).mockResolvedValue({
      images: [],
      status: "ok",
    });
    render(await WeatherNow());
    fireEvent.click(screen.getByRole("tab", { name }));
    expect(screen.getByText(toCome)).toBeInTheDocument();
    expect(screen.queryByText(fault)).not.toBeInTheDocument();
  }
);

it.each(TABS_WITHOUT_PICTURE)(
  "%s: a list that could not be read speaks of now",
  async (name, toCome, fault) => {
    vi.mocked(fetchHomeContent).mockResolvedValue(home());
    render(await WeatherNow());
    fireEvent.click(screen.getByRole("tab", { name }));
    expect(screen.getByText(fault)).toBeInTheDocument();
    expect(screen.queryByText(toCome)).not.toBeInTheDocument();
  }
);

it("speaks of each feed on its own: pictures from one, the other still to come", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home());
  vi.mocked(fetchSatelliteLatest).mockResolvedValue({
    images: [
      // Only the 20 MB original: that feed is connected, and there is nothing to draw.
      picture(3, "GOES19-ABI-taw-13-7200x4320", "NOAA/NESDIS GOES-19", 7200),
    ],
    status: "ok",
  });
  render(await WeatherNow());
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "Satellite imagery is not available right now."
  );
  fireEvent.click(screen.getByRole("tab", { name: "Wind" }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "A wind map will appear here once its feed is connected."
  );
});

it("does not pass an old model map off as the present", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home());
  vi.mocked(fetchSatelliteLatest).mockResolvedValue({
    images: [
      {
        ...picture(4, "medium-wind-10m", "ECMWF", 2000),
        observed_at: "2026-10-28T06:00:00Z",
      },
    ],
    status: "ok",
  });
  render(await WeatherNow());
  fireEvent.click(screen.getByRole("tab", { name: "Wind" }));
  expect(screen.queryAllByRole("img")).toHaveLength(0);
  // That feed is connected: its last map is only too old.
  expect(screen.getByRole("tabpanel")).toHaveTextContent(
    "Wind across Grenada is not available right now."
  );
});
