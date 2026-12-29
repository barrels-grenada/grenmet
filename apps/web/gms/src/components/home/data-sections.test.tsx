import type {
  PublicMonthSummary,
  PublicPublishedProduct,
  SectorOutlook,
} from "@barrelsgd/api-client";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  GrenadaInData,
  MonthFigures,
  SectorDeskCard,
  SectorWeek,
} from "@/components/home/data-sections";
import type { HomeContent } from "@/lib/cms";
import { fetchHomeContent } from "@/lib/cms";
import {
  fetchMonthSummary,
  fetchPublishedProducts,
  fetchSectorOutlook,
} from "@/lib/products";
import { setStoppedClock } from "@/lib/stopped-clock";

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
vi.mock("@/lib/products", () => ({
  fetchMonthSummary: vi.fn(),
  fetchPublishedProducts: vi.fn(),
  fetchSectorOutlook: vi.fn(),
}));

/** A morning forecast issued on the day the tests run, so it is in force. */
const morningForecast: PublicPublishedProduct = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "morning",
  revision: 1,
  publishedAt: "2026-10-28T11:00:00Z",
  values: { issuedAt: "2026-10-28T07:00" },
};
beforeEach(() => {
  vi.setSystemTime(new Date("2026-10-28T15:00:00Z"));
  vi.mocked(fetchPublishedProducts).mockResolvedValue({
    status: "ok",
    products: [morningForecast],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const QUIET_WEEK = /no alerts or warnings|nothing this week|plan as normal/iu;
const RAIN_UNIT = "mm";
const SUMMARY: PublicMonthSummary = {
  station_id: "78958",
  station_name: "MBIA",
  month: "2026-10",
  period_start: "2026-10-01T00:00:00Z",
  period_end: "2026-10-18T15:00:00Z",
  last_observation_at: "2026-10-18T12:00:00Z",
  observation_count: 6,
  days_elapsed: 18,
  rain_report_days: 4,
  rainfall_mm: 12.3,
  rain_days: 2,
  rain_day_threshold_mm: 0.2,
  max_temperature_c: 32.6,
  max_temperature_at: "2026-10-05T12:00:00Z",
  min_temperature_c: 23.9,
  min_temperature_at: "2026-10-01T12:00:00Z",
  provisional: true,
};

const OLD_READING = /90 minutes/u;
const MONTH_TO_DATE = /Month to date/u;
const ORANGE_LEVEL = /Orange level/u;
const GREEN_LEVEL = /Green level/u;
const MINIMAL_OR_NONE = /minimal|no impact/iu;
const NO_IMPACTS = /Nothing this week|for any sector this week/u;
const ALL_CLEAR_NOTE = /All clear · /u;
const HIGHEST = /Highest this week/u;

const home = (settings: Partial<HomeContent["settings"]>): HomeContent => ({
  deskUpdates: { status: "ok", articles: [] },
  stories: { status: "ok", articles: [] },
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
    ...settings,
  },
});

const outlookItem = (
  overrides: Partial<SectorOutlook["items"][number]> = {}
): SectorOutlook["items"][number] => ({
  source: "CAP",
  title: "Heavy Rainfall Warning",
  product: "Warning",
  colour: "orange",
  likelihood: "Medium",
  impact: "Significant",
  impacts:
    "Flash flooding is possible in low-lying areas. Avoid crossing rivers.",
  response: "Avoid flooded roads.",
  valid_from: "2026-10-28T10:00:00Z",
  valid_to: "2026-10-30T22:00:00Z",
  reference: "CAP GMS-1",
  identifier: "GMS-1",
  product_id: null,
  sectors: ["agriculture", "roads-transport"],
  affects_everyone: false,
  ...overrides,
});
const outlook = (
  items: SectorOutlook["items"],
  complete = true
): SectorOutlook => ({
  as_of: "2026-10-28T15:00:00Z",
  window_start: "2026-10-28T04:00:00Z",
  window_end: "2026-11-04T04:00:00Z",
  complete,
  items,
});
/** The card is a list item, so it is rendered inside the row's list. */
const renderCard = async (options?: { header?: boolean }) =>
  render(<ul>{await SectorDeskCard(options)}</ul>);
/** The full week, as the Plan your week page shows it. */
const renderWeek = async () => render(await SectorWeek());
const tile = (name: string) => {
  const section = screen.getByRole("region", { name });
  return within(section);
};

it("links each sector to its service page", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderWeek();
  for (const [sector, href] of [
    ["Tourism & outdoors", "/services/tourism"],
    ["Marine", "/marine"],
    ["Aviation", "/services/aviation"],
    ["Agriculture", "/services/agriculture"],
    ["Health", "/services/health"],
    ["Roads & transport", "/services/roads-transport"],
  ] as const) {
    expect(tile(sector).getByRole("link", { name: sector })).toHaveAttribute(
      "href",
      href
    );
  }
});

it("shows each tagged item under its sectors only, and says what is untagged", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(
    outlook([
      outlookItem(),
      outlookItem({
        title: "Small craft advisory",
        impacts: "Choppy seas near the coast.",
        identifier: null,
        source: "Bulletin",
        product_id: "0b3c6f1e-1111-4a2b-9c3d-222233334444",
        colour: "green",
        sectors: [],
        affects_everyone: true,
      }),
    ])
  );
  await renderWeek();
  const farming = tile("Agriculture");
  expect(
    farming.getByRole("link", { name: "Heavy Rainfall Warning" })
  ).toHaveAttribute("href", "/alerts/GMS-1");
  expect(farming.getByText(ORANGE_LEVEL)).toBeInTheDocument();
  expect(
    farming.getByText("Flash flooding is possible in low-lying areas.")
  ).toBeInTheDocument();
  expect(tile("Marine").queryByText("Heavy Rainfall Warning")).toBeNull();
  // Untagged: under every sector, labelled, linking to the issued bulletin.
  for (const sector of ["Agriculture", "Marine", "Health"]) {
    expect(tile(sector).getByText("Affects everyone")).toBeInTheDocument();
  }
  expect(
    tile("Health").getByRole("link", { name: "Small craft advisory" })
  ).toHaveAttribute(
    "href",
    "/weather/issued/0b3c6f1e-1111-4a2b-9c3d-222233334444"
  );
  expect(tile("Marine").getByText(GREEN_LEVEL)).toBeInTheDocument();
});

it("shows an All clear on its tile as a note, with no impact level", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(
    outlook([
      outlookItem({
        title: "Calm seas",
        colour: "green",
        notice_type: "All clear",
        impacts: "No hazards are expected at sea.",
        sectors: ["marine"],
        affects_everyone: false,
        identifier: "AC",
      }),
    ])
  );
  await renderWeek();
  expect(tile("Marine").getByText("Calm seas")).toBeInTheDocument();
  expect(tile("Marine").getByText(ALL_CLEAR_NOTE)).toBeInTheDocument();
  expect(tile("Marine").queryByText(HIGHEST)).toBeNull();
  expect(tile("Marine").queryByText(GREEN_LEVEL)).toBeNull();
});

it("says nothing is published for a sector, never that there is no impact", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([outlookItem()]));
  await renderWeek();
  expect(tile("Aviation").getByText("Nothing this week")).toBeInTheDocument();
  // One sector has an alert, so there is no whole-week line.
  expect(
    screen.queryByText(
      "No alerts or warnings are published for any sector this week."
    )
  ).toBeNull();
  expect(screen.queryByText(MINIMAL_OR_NONE)).toBeNull();
});

it("says once for the week when no sector has an alert or warning", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderWeek();
  expect(screen.getByRole("status")).toHaveTextContent(
    "No alerts or warnings are published for any sector this week."
  );
  // Every tile still shows, each with a short line.
  expect(screen.getAllByText("Nothing this week")).toHaveLength(6);
});

it("claims no quiet week on a page that gets no answer", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  render(
    <>
      {await SectorWeek()}
      {await SectorDeskCard()}
    </>
  );
  const text = () => document.body.textContent;
  expect(text()).toMatch(QUIET_WEEK);
  act(() => setStoppedClock(Date.now()));
  expect(text()).not.toMatch(QUIET_WEEK);
  expect(screen.getAllByText("Not known now")).toHaveLength(6);
  act(() => setStoppedClock(null));
  expect(text()).toMatch(QUIET_WEEK);
});

it("says so when the feed is unavailable or only partly read, and shows no all-clear", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(null);
  await renderCard();
  expect(screen.getByRole("status")).toHaveTextContent("can't be loaded");
  expect(screen.queryByText(NO_IMPACTS)).toBeNull();
  cleanup();
  vi.mocked(fetchSectorOutlook).mockResolvedValue(
    outlook([outlookItem()], false)
  );
  await renderCard();
  expect(screen.getByRole("status")).toHaveTextContent("may be incomplete");
});

it("shows three items a tile and counts the rest", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(
    outlook(
      ["A", "B", "C", "D", "E"].map((name) =>
        outlookItem({
          title: `Alert ${name}`,
          identifier: name,
          sectors: ["health"],
        })
      )
    )
  );
  await renderWeek();
  const health = tile("Health");
  expect(health.getAllByRole("listitem")).toHaveLength(3);
  expect(
    health.getByRole("link", { name: "2 more in alerts" })
  ).toHaveAttribute("href", "/alerts");
});

it("keeps its own name, whatever the editors' section copy says", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({
      sectionCopy: {
        "explore-today": { title: "Your day outside", intro: "Plan ahead." },
      },
    })
  );
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderCard();
  expect(screen.getByText("Plan your week")).toBeInTheDocument();
  expect(screen.queryByText("Your day outside")).not.toBeInTheDocument();
});

it("shows the live month summary with its provisional label", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchMonthSummary).mockResolvedValue({
    ...SUMMARY,
    last_observation_at: new Date().toISOString(),
  });
  render(await MonthFigures());
  expect(screen.getByText("12.3")).toBeInTheDocument();
  expect(screen.getByText("32.6")).toBeInTheDocument();
  // No "Month to date · … · provisional · to 18 October" line (owner, 28 Oct 2026).
  expect(screen.queryByText(MONTH_TO_DATE)).not.toBeInTheDocument();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("shows a figure not reported yet as words only, without a dash", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  // The fixture has no heavy rain days, wind or gusts.
  vi.mocked(fetchMonthSummary).mockResolvedValue({ ...SUMMARY });
  const { container } = render(await MonthFigures());
  expect(screen.getAllByText("Not reported yet").length).toBeGreaterThan(0);
  expect(container.textContent).not.toContain("\u2014");
  // Every label stays, so readers see which figures are still to come.
  expect(screen.getByText("Strongest gust")).toBeInTheDocument();
});

it("explains why one rain report cannot establish a dry spell", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchMonthSummary).mockResolvedValue({
    ...SUMMARY,
    days_elapsed: 22,
    rain_report_days: 1,
    rain_days: 0,
    rainfall_mm: 0,
    longest_dry_spell_days: 1,
    current_dry_spell_days: 1,
  });
  render(await MonthFigures());
  expect(screen.queryByText("Longest dry spell")).toBeNull();
  expect(
    screen.getByText(
      "Too few rain reports to show spells. 1 of 22 days reported."
    )
  ).toBeVisible();
  expect(screen.getByText("32.6")).toBeVisible();
});

it("never calls a month summary an old reading", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchMonthSummary).mockResolvedValue({ ...SUMMARY });
  render(await MonthFigures());
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(screen.queryByText(OLD_READING)).not.toBeInTheDocument();
});

it("shows an unavailable state instead of figures when the summary is missing", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchMonthSummary).mockResolvedValue(null);
  render(await MonthFigures());
  expect(screen.getByRole("status")).toHaveTextContent("not available");
  expect(screen.queryByText("32.6")).not.toBeInTheDocument();
  expect(screen.queryByText(RAIN_UNIT)).not.toBeInTheDocument();
});

it("names its section on the home page and leads to Climate", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  const section = await GrenadaInData();
  expect(section?.props).toMatchObject({
    link: { href: "/climate" },
    title: "Grenada in data",
  });
});

it.each([
  ["explore-today", SectorDeskCard],
  ["grenada-in-data", GrenadaInData],
])("hides %s on request", async (key, Section) => {
  vi.mocked(fetchHomeContent).mockResolvedValue(
    home({ hiddenSections: [key] })
  );
  expect(await Section()).toBeNull();
});

it("fills the impact meter a quarter per level, in that level's colour, grey when nothing is published", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(
    outlook([
      outlookItem(),
      outlookItem({
        title: "Small craft advisory",
        identifier: null,
        product_id: "0b3c6f1e-1111-4a2b-9c3d-222233334444",
        source: "Bulletin",
        colour: "green",
        sectors: ["marine"],
        affects_everyone: false,
      }),
    ])
  );
  await renderWeek();
  const meter = (sector: string) => tile(sector).getByRole("meter");
  const blocks = (sector: string) =>
    Array.from(meter(sector).nextElementSibling?.children ?? []);
  const filled = (sector: string) =>
    blocks(sector).filter(
      (block) => (block as HTMLElement).style.background !== ""
    ).length;
  // The orange rainfall warning is tagged for agriculture: three quarters.
  expect(meter("Agriculture")).toHaveAttribute("value", "3");
  expect(filled("Agriculture")).toBe(12);
  // A green advisory for marine: one quarter.
  expect(meter("Marine")).toHaveAttribute("value", "1");
  expect(filled("Marine")).toBe(4);
  // Nothing for aviation: every block grey, and said in words.
  expect(meter("Aviation")).toHaveAttribute("value", "0");
  expect(filled("Aviation")).toBe(0);
  expect(blocks("Aviation")).toHaveLength(16);
});

it("names the article by its headline, written from the week's alerts", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([outlookItem()]));
  await renderCard();
  const heading = screen.getByRole("heading", {
    name: "Orange level for Agriculture and Roads & transport",
  });
  const article = screen.getByRole("article");
  expect(article.getAttribute("aria-labelledby")).toBe(heading.id);
  expect(article).toHaveTextContent("Heavy Rainfall Warning · In effect until");
  cleanup();
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderCard();
  expect(
    screen.getByRole("heading", { name: "No alerts or warnings this week" })
  ).toBeInTheDocument();
});

it("says a quiet week once, in words, with no None under the icons and a Grenada photo", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderCard();
  const article = screen.getByRole("article");
  expect(article).toHaveTextContent("can plan as normal");
  expect(article).not.toHaveTextContent("Nothing is published");
  expect(within(article).queryByText("None")).toBeNull();
  expect(within(article).queryByText("No picture yet")).toBeNull();
  expect(within(article).getByRole("img")).toHaveAttribute(
    "alt",
    expect.stringContaining("St. George's")
  );
  // Screen readers still hear each sector's state.
  expect(
    within(article).getByRole("link", { name: "Health: nothing this week" })
  ).toBeInTheDocument();
});

it("drops its own byline but keeps its name when the page already shows the heading", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderCard({ header: false });
  expect(screen.queryByText("Plan your week")).toBeNull();
  expect(screen.getByRole("article")).toHaveAccessibleName(
    "No alerts or warnings this week"
  );
});

it("shows all six sectors as one row of icons, coloured by level, linking to the week", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([outlookItem()]));
  await renderCard();
  const row = screen.getByRole("list", { name: "Sectors this week" });
  const links = within(row).getAllByRole("link");
  expect(links).toHaveLength(6);
  expect(
    within(row).getByRole("link", { name: "Agriculture: Orange level" })
  ).toHaveAttribute("href", "/plan-your-week#agriculture");
  expect(
    within(row).getByRole("link", { name: "Aviation: nothing this week" })
  ).toHaveAttribute("href", "/plan-your-week#aviation");
  expect(
    screen.getByRole("link", { name: "See the whole week" })
  ).toHaveAttribute("href", "/plan-your-week");
  // The rows and meters live on the week page, not in the card.
  expect(screen.queryByRole("meter")).toBeNull();
});

it("says what to do on the week page, from the alert's response", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([outlookItem()]));
  await renderWeek();
  expect(
    tile("Agriculture").getByText("Avoid flooded roads.")
  ).toBeInTheDocument();
  expect(document.getElementById("agriculture")).not.toBeNull();
});

it("says when the outlook was read, in Grenada time", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  await renderCard();
  expect(screen.getByRole("article")).toHaveTextContent(
    "Updated Wed 28 Oct, 11:00 a.m. AST"
  );
  cleanup();
  await renderWeek();
  expect(
    screen.getByText("Updated Wed 28 Oct, 11:00 a.m. AST")
  ).toBeInTheDocument();
});

it("says the outlook is incomplete without claiming an empty week", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([], false));
  await renderWeek();
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("may be incomplete");
  expect(screen.queryAllByText(NO_IMPACTS)).toHaveLength(0);
});

it("says so on the card when the feed is unavailable, with no all-clear", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(null);
  await renderCard();
  expect(
    screen.getByRole("heading", { name: "This week's alerts and warnings" })
  ).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("can't be loaded");
  expect(
    screen.getByRole("link", { name: "Marine: not available" })
  ).toBeInTheDocument();
  expect(screen.queryByText(NO_IMPACTS)).toBeNull();
});

it("never reads as an all-clear when the feed was only partly read", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([], false));
  await renderCard();
  expect(
    screen.getByRole("heading", { name: "This week's alerts and warnings" })
  ).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("may be incomplete");
  expect(screen.queryAllByRole("link", { name: QUIET_WEEK })).toHaveLength(0);
});

it("says all sectors when an untagged warning affects everyone, and writes each level", async () => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(
    outlook([outlookItem({ sectors: [], affects_everyone: true })])
  );
  await renderCard();
  expect(
    screen.getByRole("heading", { name: "Orange level for all sectors" })
  ).toBeInTheDocument();
  const row = screen.getByRole("list", { name: "Sectors this week" });
  expect(within(row).getAllByText("Orange")).toHaveLength(6);
});

it.each([
  ["no forecast is published", { status: "ok" as const, products: [] }],
  [
    "the last forecast has expired",
    {
      status: "ok" as const,
      products: [
        {
          ...morningForecast,
          publishedAt: "2026-10-20T11:00:00Z",
          values: { issuedAt: "2026-10-20T07:00" },
        },
      ],
    },
  ],
  [
    "the forecasts cannot be read",
    { status: "unavailable" as const, products: [] as [] },
  ],
])("never says anyone can plan as normal when %s", async (_case, result) => {
  vi.mocked(fetchHomeContent).mockResolvedValue(home({}));
  vi.mocked(fetchSectorOutlook).mockResolvedValue(outlook([]));
  vi.mocked(fetchPublishedProducts).mockResolvedValue(result);
  await renderCard();
  const article = screen.getByRole("article");
  expect(article).toHaveAccessibleName("No alerts or warnings this week");
  expect(article).toHaveTextContent(
    "There is no current public forecast to show."
  );
  expect(article).not.toHaveTextContent("plan as normal");
});
