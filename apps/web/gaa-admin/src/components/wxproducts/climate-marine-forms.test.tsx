import { SessionUserProvider } from "@barrelsgd/auth";
import type { StoredProduct } from "@barrelsgd/gms/products";
import { emptyProduct } from "@barrelsgd/gms/products";
import {
  act,
  render as baseRender,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";
import { ClimateFigures } from "./climate-figures";
import { ProductDesk } from "./product-desk";

// The Climate Bulletin, Marine Forecast and Marine bulletin forms, from the
// field to the request: the real product actions run against a stubbed fetch.

const USER_ID = "7d517fe0-a25b-4f12-a2b4-eaaed8116010";
const seasonSummary = vi.hoisted(() => vi.fn());
const monthSummary = vi.hoisted(() => vi.fn());
const tides = vi.hoisted(() => vi.fn());
const draftAccess = vi.hoisted(() => ({ allowed: true }));
vi.mock("./eregister-access", () => ({
  useEregisterCan: () => (key: string) =>
    key !== "wxproducts.products.draft" || draftAccess.allowed,
}));
vi.mock("./cap-forecast-picker", () => ({ CapForecastPicker: () => null }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  almanacGetAstronomy: () => ({
    unwrap: async () => ({ days: [], phases: [] }),
  }),
  almanacGetTides: tides,
  eregisterPublicCurrentConditions: () => ({
    unwrap: async () => ({ observation: null }),
  }),
  eregisterSeasonSummary: seasonSummary,
  eregisterPublicMonthSummary: monthSummary,
  useAuthGetEffectiveAccess: () => ({
    data: {
      is_superuser: false,
      all_scope_permission_keys: [],
      permission_keys: [],
    },
  }),
}));

const CONFIRMATION = /checked the content/u;
const REGISTER_DOWN = /The register is unavailable/u;
const NO_READINGS = /No register readings for this month/u;
const ENTER_MONTH = /Enter the month reviewed as YYYY-MM\./u;
const NHC_FILL = /Fill empty fields from NHC/u;
const FILLED_NOTE = /^From NHC/u;
const START_FROM = /^Start from /u;
const EARLIER_NIGHT = /Tonight's text was written for an earlier night/u;
const TIDE_FILLED = /^Filled from the tide table/u;
const LEFT_OUT = /Tide.+left out/u;

interface SentProduct {
  action: string;
  guidance: { sources?: unknown[] } | null;
  kind: string;
  values: Record<string, string>;
}
type Send = (body: SentProduct) => Response | Promise<Response>;

const nhcProduct = {
  edition_id: "7f1c3a52-0a52-4c7e-9a52-000000000001",
  product_key: "nhc:offnt3",
  title: "OFFNT3",
  issued_at: "2026-11-09T19:52:00Z",
  sha256: "a".repeat(64),
  url: null,
};

/** The server: what it was sent, and how it answers the next save. */
let sent: SentProduct[] = [];
let save: Send;
let stored: StoredProduct[] = [];
let nhcGuidance: unknown;

const accept: Send = (body) =>
  Response.json({
    ...body,
    id: "7d517fe0-a25b-4f12-a2b4-eaaed8116010",
    revision: 1,
    publishedRevision: body.action === "publish" ? 1 : null,
    updatedAt: "2026-11-09T12:00:00Z",
  });

const refuse =
  (status: number, detail: string): Send =>
  () =>
    Response.json({ detail }, { status });

async function server(input: unknown, init?: RequestInit): Promise<Response> {
  const path = String(input);
  if (path === "/_backend/browser-session")
    return Response.json({
      userId: USER_ID,
      csrfToken: "proof",
    });
  if (path.startsWith("/_backend/weather/products?"))
    return Response.json({ products: stored });
  if (path === "/_backend/weather/products/preview") {
    const body = JSON.parse(String(init?.body));
    return Response.json({
      kind: body.kind,
      values: body.values,
      guidance: body.guidance,
      errors: [],
      checked_at: "2026-11-09T16:00:00Z",
    });
  }
  if (path === "/_backend/weather/products/preview/pdf")
    return new Response("%PDF", {
      headers: { "content-type": "application/pdf" },
    });
  if (path === "/_backend/weather/products" && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as SentProduct;
    sent.push(body);
    return await save(body);
  }
  if (path === "/_backend/wxwatch/nhc/marine-guidance" && nhcGuidance)
    return Response.json(nhcGuidance);
  return Response.json({ detail: "Not found" }, { status: 404 });
}

function render(ui: ReactElement) {
  return baseRender(
    <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
      <SessionUserProvider
        user={{
          id: USER_ID,
          email: "forecaster@example.test",
          full_name: "Signed In Forecaster",
          is_active: true,
          is_superuser: false,
        }}
      >
        {ui}
      </SessionUserProvider>
    </GmsCatalogueProvider>
  );
}

beforeEach(() => {
  sent = [];
  draftAccess.allowed = true;
  stored = [];
  nhcGuidance = null;
  save = accept;
  tides.mockReset().mockReturnValue({ unwrap: async () => ({ events: [] }) });
  seasonSummary.mockReset().mockReturnValue({ unwrap: async () => ({}) });
  monthSummary.mockReset();
  monthSummary.mockResolvedValue({ data: { summary: null } });
  vi.stubGlobal("fetch", vi.fn(server));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T16:00:00Z"));
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Kind =
  | "climate-bulletin"
  | "evening"
  | "marine"
  | "marine-forecast"
  | "midday"
  | "morning";

async function open(kind: Kind) {
  render(<ProductDesk description="Test desk." kinds={[kind]} title="Desk" />);
  await waitFor(() => expect(button("Validate and preview")).toBeEnabled());
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(label, { exact: true });
function type(label: string, value: string) {
  fireEvent.change(field(label), { target: { value } });
}
async function choose(label: string, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}
async function saveDraft(): Promise<SentProduct> {
  const before = sent.length;
  fireEvent.click(button("Save draft"));
  await waitFor(() => expect(sent).toHaveLength(before + 1));
  const body = sent.at(-1);
  if (!body) throw new Error("nothing was sent");
  return body;
}

/** Every typed climate field: its label on the form, its key, what is typed. */
const CLIMATE_TYPED: [label: string, key: string, value: string][] = [
  ["Volume *", "volume", "7"],
  ["Issue number *", "issue", "11"],
  ["Month reviewed (YYYY-MM) *", "month", "2026-09"],
  ["Contacts for more information (one per line)", "contacts", "Desk\nDuty"],
  ["El Niño-Southern Oscillation (ENSO) *", "enso", "ENSO wording"],
  ["Sea surface temperatures (SSTs) *", "sst", "SST wording"],
  ["Potential evapotranspiration (mm/day) *", "pet", "4.6"],
  [
    "Atmospheric water demand compared with supply (times) *",
    "petRatio",
    "1.35",
  ],
  ["Precipitation outlook *", "precipOutlook", "Rain outlook"],
  ["Normal range for the season (mm), from *", "precipRangeMin", "310.5"],
  ["Normal range for the season (mm), to *", "precipRangeMax", "520"],
  ["Wet days outlook *", "wetDaysOutlook", "Wet days wording"],
  ["Usual number of wet days, from *", "wetDaysMin", "41"],
  ["Usual number of wet days, to *", "wetDaysMax", "52"],
  ["7-day wet spells outlook *", "wetSpellsOutlook", "Spells wording"],
  ["Historical number of 7-day wet spells, from *", "wetSpellsMin", "2"],
  ["Historical number of 7-day wet spells, to *", "wetSpellsMax", "5"],
  ["Extreme 3-day wet spells outlook *", "extremeSpellsOutlook", "Extreme"],
  [
    "Historical number of extreme 3-day wet spells (leave 'from' empty or 0 for 'up to'), from",
    "extremeSpellsMin",
    "0",
  ],
  [
    "Historical number of extreme 3-day wet spells (leave 'from' empty or 0 for 'up to'), to *",
    "extremeSpellsMax",
    "3",
  ],
  ["Mean temperature outlook *", "tempMeanOutlook", "Mean wording"],
  ["Maximum (daytime) temperature outlook *", "tempMaxOutlook", "Day wording"],
  ["Normal maximum temperature (°C), from *", "tempMaxRangeMin", "29.8"],
  ["Normal maximum temperature (°C), to *", "tempMaxRangeMax", "31.4"],
  [
    "Minimum (night-time) temperature outlook *",
    "tempMinOutlook",
    "Night wording",
  ],
  ["Normal minimum temperature (°C), from *", "tempMinRangeMin", "23.1"],
  ["Normal minimum temperature (°C), to *", "tempMinRangeMax", "24.7"],
  ["Potential heat stress (optional; adds the table)", "heatStress", "Likely"],
  ["Extreme heat (optional; adds the table)", "extremeHeat", "Unlikely"],
  ["Drought outlook *", "droughtOutlook", "Drought wording"],
  ["Agriculture", "impactAgriculture", "Crops"],
  ["Water", "impactWater", "Tanks"],
  ["Health", "impactHealth", "Clinics"],
  ["Tourism", "impactTourism", "Visitors"],
  ["Disaster Risk Management", "impactDrm", "Shelters"],
  ["Energy", "impactEnergy", "Demand"],
  ["Fisheries", "impactFisheries", "Boats"],
  ["Infrastructure", "impactInfrastructure", "Drains"],
  ["General implications", "generalImplications", "General wording"],
  ...(
    [
      ["Rainfall (mm)", "verifyRainfall", 100],
      ["Wet days", "verifyWetDays", 10],
      ["7-day wet spell", "verifyWetSpell", 1],
      ["Tmax (°C)", "verifyTmax", 30],
      ["Tmin (°C)", "verifyTmin", 22],
    ] as const
  ).flatMap(([label, prefix, base]): [string, string, string][] => [
    [`${label}, outlook *`, `${prefix}Outlook`, `${label} expected`],
    [`${label}, normal range, from *`, `${prefix}RangeMin`, `${base}.1`],
    [`${label}, normal range, to *`, `${prefix}RangeMax`, `${base}.9`],
    [`${label}, observed *`, `${prefix}Observed`, `${base}.5`],
  ]),
  [
    "Last month's question and its answer",
    "triviaAnswer",
    "Last answer wording",
  ],
  ["This month's question, with options", "triviaQuestion", "New question"],
];
const SPI: [label: string, key: string, option: string][] = [
  ["SPI, month reviewed *", "spi1", "Severely Dry"],
  ["SPI, 3 months *", "spi3", "Normal"],
  ["SPI, 6 months *", "spi6", "Moderately Wet"],
  ["SPI, 12 months *", "spi12", "Exceptionally Wet"],
];

it("sends every typed climate field under its own key, unchanged", async () => {
  await open("climate-bulletin");
  for (const [label, , value] of CLIMATE_TYPED) type(label, value);
  for (const [label, , option] of SPI) await choose(label, option);
  const { values } = await saveDraft();
  expect(values).toMatchObject(
    Object.fromEntries(
      [...CLIMATE_TYPED, ...SPI].map(([, key, value]) => [key, value])
    )
  );
});

it("sends untouched and cleared climate figures as empty, never as zero", async () => {
  await open("climate-bulletin");
  type("Potential evapotranspiration (mm/day) *", "4.6");
  type("Potential evapotranspiration (mm/day) *", "");
  const { values } = await saveDraft();
  for (const key of [
    "pet",
    "petRatio",
    "precipRangeMin",
    "precipRangeMax",
    "extremeSpellsMin",
    "tempMaxRangeMin",
    "verifyRainfallObserved",
  ])
    expect(values[key]).toBe("");
});

/** Marine numbers are entered in knots and metres: nothing is converted. */
const MARINE_NUMBERS: [label: string, key: string, value: string][] = [
  ["Speed from (kt) *", "windSpeedMin", "15"],
  ["Speed to (kt)", "windSpeedMax", "20"],
  ["Gusts (kt)", "windGust", "27"],
  ["Waves from (m) *", "waveHeightMin", "1.5"],
  ["Waves to (m)", "waveHeightMax", "2.5"],
  ["Swell height (m)", "swellHeight", "1.2"],
  ["Swell period (s)", "swellPeriod", "8"],
  ["Tide 1 height (m)", "tide1Height", "0.45"],
];

it.each(["marine-forecast", "marine"] as const)(
  "sends the %s wind in knots and heights in metres, as typed",
  async (kind) => {
    await open(kind);
    for (const [label, , value] of MARINE_NUMBERS) type(label, value);
    await choose("Direction from *", "ENE");
    await choose("Sea state from *", "Moderate");
    const body = await saveDraft();
    expect(body.kind).toBe(kind);
    expect(body.values).toMatchObject({
      ...Object.fromEntries(
        MARINE_NUMBERS.map(([, key, value]) => [key, value])
      ),
      windDirFrom: "ENE",
      seaStateFrom: "Moderate",
    });
  }
);

it.each(["marine-forecast", "marine"] as const)(
  "sends the %s form's untouched and cleared numbers as empty, never as zero",
  async (kind) => {
    await open(kind);
    type("Speed from (kt) *", "15");
    type("Speed from (kt) *", "");
    const { values } = await saveDraft();
    for (const [, key] of MARINE_NUMBERS) expect(values[key]).toBe("");
    expect(values.visibilityMin).toBe("");
  }
);

it("tells the forecaster what typed knots come to in mph and km/h", async () => {
  await open("marine-forecast");
  type("Speed from (kt) *", "20");
  expect(screen.getByText("≈ 23 mph · 37 km/h")).toBeInTheDocument();
});

it("saves what NHC filled in knots and metres, citing the edition", async () => {
  nhcGuidance = {
    status: "available",
    zone_id: "AMZ058",
    zone_name: "Offshore Waters",
    product: nhcProduct,
    periods: [
      {
        label: "TONIGHT",
        text: "",
        wind_direction_from: "E",
        wind_direction_to: null,
        wind_min_kt: 15,
        wind_max_kt: 20,
        gust_kt: null,
        sea_min_ft: 3,
        sea_max_ft: 5,
        weather: [],
      },
    ],
    outlook: null,
    stale: false,
  };
  await open("marine-forecast");
  fireEvent.click(await screen.findByRole("button", { name: NHC_FILL }));
  const body = await saveDraft();
  expect(body.values).toMatchObject({
    windSpeedMin: "15",
    windSpeedMax: "20",
    windGust: "",
    waveHeightMin: "0.91",
    waveHeightMax: "1.52",
  });
  expect(body.guidance?.sources).toEqual([nhcProduct]);
});

// New year: Grenada is UTC−04:00, so 03:59 UTC on 1 January is still December.
it.each([
  {
    kind: "climate-bulletin",
    now: "2027-01-01T03:59:00Z",
    expected: {
      month: "2026-11",
      issuedAt: "2026-12-31T10:00",
      validTo: "2027-01-15T23:59",
    },
  },
  {
    kind: "climate-bulletin",
    now: "2027-01-01T04:00:00Z",
    expected: {
      month: "2026-12",
      issuedAt: "2027-01-01T10:00",
      validTo: "2027-01-15T23:59",
    },
  },
  {
    kind: "marine-forecast",
    now: "2027-01-01T03:59:00Z",
    expected: {
      issuedAt: "2026-12-31T05:00",
      validFrom: "2026-12-31T05:00",
      validTo: "2027-01-01T05:00",
    },
  },
  {
    kind: "marine-forecast",
    now: "2027-01-01T04:00:00Z",
    expected: {
      issuedAt: "2027-01-01T05:00",
      validFrom: "2027-01-01T05:00",
      validTo: "2027-01-02T05:00",
    },
  },
  {
    kind: "marine",
    now: "2027-01-01T03:59:00Z",
    expected: {
      issuedAt: "2026-12-31T05:00",
      validTo: "2027-01-01T05:00",
    },
  },
] as const)(
  "dates a new $kind by the Grenada calendar at $now",
  async ({ kind, now, expected }) => {
    vi.setSystemTime(new Date(now));
    await open(kind);
    expect((await saveDraft()).values).toMatchObject(expected);
  }
);

const FORMS = [
  {
    kind: "climate-bulletin",
    typed: [
      ["El Niño-Southern Oscillation (ENSO) *", "enso", "Neutral ENSO"],
      ["Potential evapotranspiration (mm/day) *", "pet", "4.6"],
    ],
  },
  {
    kind: "marine-forecast",
    typed: [
      ["Synopsis *", "synopsis", "Fresh trades"],
      ["Speed from (kt) *", "windSpeedMin", "15"],
    ],
  },
  {
    kind: "marine",
    typed: [
      ["Synopsis *", "synopsis", "Hazardous seas"],
      ["Waves from (m) *", "waveHeightMin", "2.5"],
    ],
  },
] as const;

const FAILURES: [name: string, answer: Send, message: string][] = [
  [
    "a refusal (409)",
    refuse(409, "This product changed. Reload it before saving."),
    "This product changed. Reload it before saving.",
  ],
  [
    "a refusal (403)",
    refuse(403, "You may not publish this product."),
    "You may not publish this product.",
  ],
  [
    "a server error (500)",
    refuse(500, "Internal server error"),
    "Check your session and connection, then try again.",
  ],
  [
    "a gateway page (502)",
    () => new Response("<html>Bad gateway</html>", { status: 502 }),
    "Could not save. Check your session and connection, then try again.",
  ],
  [
    "no connection",
    () => Promise.reject(new TypeError("Failed to fetch")),
    "Could not save. Check your session and connection, then try again.",
  ],
];

const problem = () =>
  screen.findByRole("alert", { name: "There is a problem" });

it.each(
  FORMS.flatMap((form) =>
    FAILURES.map(([name, answer, message]) => ({
      ...form,
      name,
      answer,
      message,
    }))
  )
)(
  "keeps the typed $kind and says what is wrong after $name",
  async ({ kind, typed, answer, message }) => {
    save = answer;
    await open(kind);
    for (const [label, , value] of typed) type(label, value);
    await saveDraft();
    expect(await problem()).toHaveTextContent(message);
    expect(screen.queryByText("Draft saved.")).toBeNull();
    expect(screen.getByText("New draft")).toBeInTheDocument();
    for (const [label, , value] of typed)
      expect(field(label).value).toBe(value);
    // The next press sends the same text again.
    await waitFor(() => expect(button("Save draft")).toBeEnabled());
    save = accept;
    const retried = await saveDraft();
    expect(retried.values).toMatchObject(
      Object.fromEntries(typed.map(([, key, value]) => [key, value]))
    );
    expect(await screen.findByText("Draft saved.")).toBeInTheDocument();
    expect(screen.queryByRole("alert", { name: "There is a problem" })).toBe(
      null
    );
  }
);

it("removes the earlier success message when a later save is refused", async () => {
  await open("marine-forecast");
  await saveDraft();
  expect(await screen.findByText("Draft saved.")).toBeInTheDocument();
  save = refuse(409, "This product changed. Reload it before saving.");
  await waitFor(() => expect(button("Save draft")).toBeEnabled());
  await saveDraft();
  await problem();
  expect(screen.queryByText("Draft saved.")).toBeNull();
});

async function reviewForPublication() {
  fireEvent.click(button("Validate and preview"));
  fireEvent.click(await screen.findByRole("checkbox", { name: CONFIRMATION }));
  await waitFor(() => expect(button("Publish to GMS")).toBeEnabled());
}

it.each(["climate-bulletin", "marine-forecast"] as const)(
  "never reads a refused %s publication as published",
  async (kind) => {
    save = refuse(422, "An expired product cannot be published");
    await open(kind);
    await reviewForPublication();
    fireEvent.click(button("Publish to GMS"));
    expect(await problem()).toHaveTextContent(
      "An expired product cannot be published"
    );
    expect(sent.at(-1)?.action).toBe("publish");
    expect(screen.getByText("Not published")).toBeInTheDocument();
    expect(screen.queryByText("Published.", { exact: false })).toBeNull();
  }
);

it.each(["Save draft", "Publish to GMS"] as const)(
  "sends once when %s is pressed twice",
  async (name) => {
    let answer: (response: Response) => void = () => undefined;
    let body: SentProduct | undefined;
    save = (received) => {
      body = received;
      return new Promise<Response>((resolve) => {
        answer = resolve;
      });
    };
    await open("marine-forecast");
    if (name === "Publish to GMS") await reviewForPublication();
    fireEvent.click(button(name));
    fireEvent.click(button(name));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(button(name)).toBeDisabled();
    await act(async () => {
      if (body) answer(await accept(body));
    });
    expect(sent).toHaveLength(1);
  }
);

const summary = {
  station_id: "78958",
  month: "2026-10",
  rainfall_mm: 182.4,
  rain_days: 17,
  heavy_rain_days: 4,
  longest_dry_spell_days: 6,
  max_temperature_c: 33.1,
  min_temperature_c: 22.6,
};
const figure = (label: string) =>
  screen.getByText(label).nextElementSibling?.textContent;

it("shows the register figures for the month reviewed with their units", async () => {
  monthSummary.mockResolvedValue({ data: { summary } });
  await open("climate-bulletin");
  await screen.findByText("Rainfall");
  expect(monthSummary).toHaveBeenLastCalledWith(
    expect.objectContaining({ query: { month: "2026-10" } })
  );
  expect(figure("Rainfall")).toBe("182.4 mm");
  expect(figure("Rain days")).toBe("17");
  expect(figure("Longest dry spell")).toBe("6 days");
  expect(figure("Highest temperature")).toBe("33.1 °C");
  expect(figure("Lowest temperature")).toBe("22.6 °C");
});

it.each([
  ["an error answer", () => Promise.resolve({ error: { detail: "Down" } })],
  ["no connection", () => Promise.reject(new TypeError("Failed to fetch"))],
])(
  "says the register is unavailable after %s, not that the month is empty",
  async (_, answer) => {
    monthSummary.mockImplementation(answer);
    render(<ClimateFigures month="2026-10" />);
    expect(await screen.findByText(REGISTER_DOWN)).toBeInTheDocument();
    expect(screen.queryByText(NO_READINGS)).toBeNull();
    expect(screen.queryByText("Rainfall")).toBeNull();
  }
);

it("says a month without readings has none, with no figures", async () => {
  render(<ClimateFigures month="2026-10" />);
  expect(await screen.findByText(NO_READINGS)).toBeInTheDocument();
  expect(screen.queryByText("Rainfall")).toBeNull();
});

it("asks for a real month and reads nothing for month 13", () => {
  render(<ClimateFigures month="2026-13" />);
  expect(screen.getByText(ENTER_MONTH)).toBeInTheDocument();
  expect(monthSummary).not.toHaveBeenCalled();
});

it("ignores a late answer for the month reviewed before", async () => {
  const answers = new Map<string, (value: unknown) => void>();
  monthSummary.mockImplementation(
    ({ query }: { query: { month: string } }) =>
      new Promise((resolve) => answers.set(query.month, resolve))
  );
  const view = baseRender(<ClimateFigures month="2026-12" />);
  view.rerender(<ClimateFigures month="2027-01" />);
  const answer = (month: string, rainfall_mm: number) =>
    act(() => {
      answers.get(month)?.({
        data: { summary: { ...summary, rainfall_mm } },
      });
      return Promise.resolve();
    });
  await answer("2027-01", 12);
  await answer("2026-12", 999);
  expect(figure("Rainfall")).toBe("12 mm");
});

it("lists each problem of a refused climate draft against its own field", async () => {
  // FastAPI joins every problem of one refusal into `detail`, one per line.
  save = refuse(
    422,
    "Potential evapotranspiration (mm/day): enter a value from 0 to 20\nNormal maximum temperature (°C), from: enter a value from 10 to 45"
  );
  await open("climate-bulletin");
  type("Potential evapotranspiration (mm/day) *", "46");
  type("Normal maximum temperature (°C), from *", "3");
  await saveDraft();
  await problem();
  expect(button("2 problems")).toBeInTheDocument();
  expect(
    field("Potential evapotranspiration (mm/day) *")
  ).toHaveAccessibleDescription(
    "Potential evapotranspiration (mm/day): enter a value from 0 to 20"
  );
  expect(
    field("Normal maximum temperature (°C), from *")
  ).toHaveAccessibleDescription(
    "Normal maximum temperature (°C), from: enter a value from 10 to 45"
  );
});

/** Values true only of the day of an issue: a copy must not carry them over. */
const DATED_VALUES: [
  kind: Kind,
  text: string,
  dated: Record<string, string>,
][] = [
  [
    "marine-forecast",
    "synopsis",
    {
      tide1Type: "High",
      tide1Time: "05:12",
      tide1Height: "0.61",
      tide4Time: "23:40",
      sunrise: "06:20",
      sunset: "17:38",
      moonrise: "11:02",
      moonset: "22:47",
      moonPhase: "First quarter",
      moonPhaseDate: "2026-11-09",
    },
  ],
  [
    "morning",
    "summary",
    {
      sunsetToday: "17:38",
      sunriseTomorrow: "06:21",
      sunrise: "6:20 am",
      tide1Time: "05:12",
    },
  ],
  [
    "midday",
    "summary",
    {
      sunrise: "6:20 am",
      sunset: "5:38 pm",
      observedTemperature: "29.4",
      tide2Height: "0.12",
    },
  ],
  [
    "evening",
    "summary",
    // Tonight's block; the outlook days are covered by date below.
    { tide1Type: "Low", tide2Time: "18:05" },
  ],
];

it.each(DATED_VALUES)(
  "leaves tide, sun and moon values out of a %s started from the last issue",
  async (kind, text, dated) => {
    stored = [
      {
        id: "9a517fe0-a25b-4f12-a2b4-eaaed8116020",
        kind,
        values: {
          ...emptyProduct(kind, "2026-11-08"),
          ...dated,
          [text]: "Wording of the earlier issue.",
          windDirFrom: "E",
        },
        revision: 2,
        publishedRevision: 2,
        updatedAt: "2026-11-08T11:00:00Z",
      },
    ];
    await open(kind);

    fireEvent.click(await screen.findByRole("button", { name: START_FROM }));
    // Read before the save replaces the message.
    const told = screen.queryByText(LEFT_OUT) !== null;
    const { values } = await saveDraft();

    expect(values).toMatchObject({
      ...Object.fromEntries(Object.keys(dated).map((key) => [key, ""])),
      [text]: "Wording of the earlier issue.",
      windDirFrom: "E",
    });
    expect(told).toBe(true);
  }
);

const OUTLOOK_DAYS = [1, 2, 3, 4];
/** What one outlook day of the earlier issue says, by form key suffix. */
const outlookDay = (n: number): [name: string, value: string][] => [
  ["Weather", `Weather of day ${n}`],
  ["Max", `3${n}`],
  ["Min", `2${n}`],
  ["WindDirFrom", ["N", "NE", "E", "SE"][n - 1] ?? ""],
  ["WaveHeightMin", `1.${n}`],
];

// Today is 15 November: the outlook covers 16 to 19 November.
it.each([
  ["yesterday", "2026-11-14", [2, 3, 4, 0], "Day 4 is empty"],
  ["three days ago", "2026-11-12", [4, 0, 0, 0], "Days 2, 3 and 4 are empty"],
  ["a week ago", "2026-11-08", [0, 0, 0, 0], "Days 1, 2, 3 and 4 are empty"],
  ["without day dates", null, [0, 0, 0, 0], "Days 1, 2, 3 and 4 are empty"],
])(
  "copies an evening outlook by date from an issue %s",
  async (_case, date, from, emptyDays) => {
    const source = emptyProduct("evening", date ?? "2026-11-14");
    for (const n of OUTLOOK_DAYS) {
      for (const [name, value] of outlookDay(n))
        source[`day${n}${name}`] = value;
      source[`day${n}Sunrise`] = "6:20 am";
      source[`day${n}Tide1Type`] = "High";
      source[`day${n}Tide1Time`] = "05:12";
      if (date === null) source[`day${n}Date`] = "";
    }
    stored = [
      {
        id: "9a517fe0-a25b-4f12-a2b4-eaaed8116021",
        kind: "evening",
        values: {
          ...source,
          // Tonight's maximum is hidden on the evening form; older issues hold it.
          maxTemperature: "31",
          rainChance: "Not given",
          summary: "Tonight as before.",
        },
        revision: 2,
        publishedRevision: 2,
        updatedAt: "2026-11-14T22:00:00Z",
      },
    ];
    await open("evening");

    fireEvent.click(await screen.findByRole("button", { name: START_FROM }));
    const told = screen.queryByText(emptyDays, { exact: false }) !== null;
    expect(screen.getByText(EARLIER_NIGHT)).toBeInTheDocument();
    const { values } = await saveDraft();

    expect(values).toMatchObject({
      summary: "Tonight as before.",
      maxTemperature: "",
      rainChance: "",
      day1Date: "2026-11-16",
      day4Date: "2026-11-19",
    });
    for (const day of OUTLOOK_DAYS) {
      const sourceDay = from[day - 1] ?? 0;
      for (const [name, value] of outlookDay(sourceDay))
        expect(values[`day${day}${name}`]).toBe(sourceDay ? value : "");
      for (const name of ["Sunrise", "Tide1Type", "Tide1Time"])
        expect(values[`day${day}${name}`]).toBe("");
    }
    expect(told).toBe(true);
  }
);

/** A published marine forecast; `over` changes what matters to the case. */
function issuedMarine(
  synopsis: string,
  date: string,
  over: Partial<StoredProduct> = {}
): StoredProduct {
  return {
    id: crypto.randomUUID(),
    kind: "marine-forecast",
    values: { ...emptyProduct("marine-forecast", date), synopsis },
    revision: 2,
    publishedRevision: 2,
    updatedAt: `${date}T11:00:00Z`,
    ...over,
  };
}
async function startFromLast() {
  fireEvent.click(await screen.findByRole("button", { name: START_FROM }));
}

it.each([
  [
    "an unfinished edit of a published one",
    issuedMarine("Not issued.", "2026-11-14", { revision: 3 }),
  ],
  [
    "an older one saved again today",
    issuedMarine("Older.", "2026-11-10", {
      updatedAt: "2026-11-15T11:00:00Z",
    }),
  ],
])("starts from the latest issue, not from %s", async (_case, other) => {
  // The server lists the last saved first.
  stored = [other, issuedMarine("Last issued.", "2026-11-13")];
  await open("marine-forecast");
  await startFromLast();
  expect((await saveDraft()).values.synopsis).toBe("Last issued.");
});

it("offers no copy when every published forecast has an unfinished edit", async () => {
  stored = [issuedMarine("Not issued.", "2026-11-14", { revision: 3 })];
  await open("marine-forecast");
  expect(screen.queryByRole("button", { name: START_FROM })).toBeNull();
});

it("drops the NHC citation when the copy replaces what NHC filled", async () => {
  stored = [issuedMarine("Last issued.", "2026-11-14")];
  nhcGuidance = {
    status: "available",
    zone_id: "AMZ058",
    zone_name: "Offshore Waters",
    product: nhcProduct,
    periods: [
      {
        label: "TONIGHT",
        text: "",
        wind_direction_from: "E",
        wind_direction_to: null,
        wind_min_kt: 15,
        wind_max_kt: 20,
        gust_kt: null,
        sea_min_ft: 3,
        sea_max_ft: 5,
        weather: [],
      },
    ],
    outlook: null,
    stale: false,
  };
  await open("marine-forecast");
  fireEvent.click(await screen.findByRole("button", { name: NHC_FILL }));
  expect(screen.getByText(FILLED_NOTE)).toBeInTheDocument();

  await startFromLast();

  expect(screen.queryByText(FILLED_NOTE)).toBeNull();
  expect((await saveDraft()).guidance).toBeNull();
});

it("does not call Tonight's text old when the issue is from the same day", async () => {
  stored = [
    {
      id: "9a517fe0-a25b-4f12-a2b4-eaaed8116022",
      kind: "evening",
      values: emptyProduct("evening", "2026-11-15"),
      revision: 2,
      publishedRevision: 2,
      updatedAt: "2026-11-15T22:00:00Z",
    },
  ];
  await open("evening");
  await startFromLast();
  expect(screen.getByRole("status")).toHaveTextContent("issued 15 Nov 2026");
  expect(screen.queryByText(EARLIER_NIGHT)).toBeNull();
});

it("names the date of the issue it offers", async () => {
  stored = [
    issuedMarine("Not issued.", "2026-11-14", { revision: 3 }),
    issuedMarine("Last issued.", "2026-11-13"),
  ];
  await open("marine-forecast");
  expect(
    await screen.findByRole("button", {
      name: "Start from issue of 13 Nov 2026",
    })
  ).toBeInTheDocument();
});

const tideTable = {
  station: "pric",
  events: [
    {
      event_type: "HIGH",
      time_local: "2026-11-15T05:12:00-04:00",
      height_m_mllw: 0.6,
    },
  ],
};

it("fills a copy's tides again from the table", async () => {
  stored = [issuedMarine("Last issued.", "2026-11-14")];
  tides.mockReturnValue({ unwrap: () => Promise.resolve(tideTable) });
  await open("marine-forecast");
  expect(await screen.findByText(TIDE_FILLED)).toBeInTheDocument();

  await startFromLast();

  expect(await screen.findByDisplayValue("05:12")).toBeInTheDocument();
  expect(screen.getByText(TIDE_FILLED)).toBeInTheDocument();
  expect(tides).toHaveBeenCalledTimes(2);
});

it("ignores a fill that answers after the copy", async () => {
  stored = [issuedMarine("Last issued.", "2026-11-14")];
  let answer: (table: typeof tideTable) => void = () => undefined;
  const late = new Promise<typeof tideTable>((resolve) => {
    answer = resolve;
  });
  tides.mockReturnValueOnce({ unwrap: () => late });
  await open("marine-forecast");
  expect(tides).toHaveBeenCalledOnce();

  await startFromLast();
  await act(async () => {
    answer(tideTable);
    await late;
  });

  expect((await saveDraft()).values).toMatchObject({
    tide1Type: "",
    tide1Time: "",
    tide1Height: "",
  });
});

it("dates a copy by the day of the click on a desk left open past midnight", async () => {
  // 28 December, 23:50 in Grenada.
  vi.setSystemTime(new Date("2026-12-29T03:50:00Z"));
  const source = emptyProduct("evening", "2026-12-28");
  source.day2Weather = "Wording for 30 December.";
  stored = [
    {
      id: "9a517fe0-a25b-4f12-a2b4-eaaed8116023",
      kind: "evening",
      values: source,
      revision: 2,
      publishedRevision: 2,
      updatedAt: "2026-12-28T22:00:00Z",
    },
  ];
  await open("evening");
  const start = await screen.findByRole("button", { name: START_FROM });

  vi.setSystemTime(new Date("2026-12-29T04:10:00Z"));
  fireEvent.click(start);

  expect(screen.getByText(EARLIER_NIGHT)).toBeInTheDocument();
  expect((await saveDraft()).values).toMatchObject({
    issuedAt: "2026-12-29T18:00",
    day1Date: "2026-12-30",
    day1Weather: "Wording for 30 December.",
    day4Date: "2027-01-02",
  });
});

const PROVISIONAL = /Register values are provisional/u;
const UNCONFIRMED_RULE = /GMS has not confirmed the rule/u;
const MISSING_RAIN = /Rain is missing on 2 days.*August/u;
const SAVED_CLIMATE = /Climate Bulletin.*2026/u;
const OBSERVED_BUTTON = /Fill again: observed climate/u;
const RAIN_OBS = "Rainfall (mm), observed *";
const WET_OBS = "Wet days, observed *";
const MAX_OBS = "Tmax (°C), observed *";
const MIN_OBS = "Tmin (°C), observed *";
const REVIEW_MONTH = "Month reviewed (YYYY-MM) *";

function climateAnswer(rain: number | null = 30.2, tmax = 31) {
  const metric = (value: number | null) => ({
    value,
    days_counted: value === null ? 90 : 92,
    days_expected: 92,
    incomplete_months: value === null ? ["2026-08"] : [],
    reason: value === null ? "Rain is missing on 2 days." : null,
  });
  return {
    rainfall: metric(rain),
    wet_days: metric(rain === null ? null : 22),
    tmax: metric(tmax),
    tmin: metric(23),
    provisional: true,
  };
}

it("fills observed fields, preserves typed and cleared values, and refreshes untouched fields", async () => {
  seasonSummary.mockImplementation(
    ({ query: { month } }: { query: { month: string } }) => ({
      unwrap: async () =>
        month === "2026-09" ? climateAnswer() : climateAnswer(null, 29),
    })
  );
  await open("climate-bulletin");
  type(MIN_OBS, "0");
  type(REVIEW_MONTH, "2026-09");
  await waitFor(() => expect(field(RAIN_OBS).value).toBe("30.2"));
  expect(field(WET_OBS).value).toBe("22");
  expect(field(MAX_OBS).value).toBe("31");
  expect(field(MIN_OBS).value).toBe("0");
  expect(screen.getByText(PROVISIONAL)).toBeVisible();
  type(WET_OBS, "");
  type(REVIEW_MONTH, "2026-10");
  await waitFor(() => expect(field(MAX_OBS).value).toBe("29"));
  expect(field(RAIN_OBS).value).toBe("");
  expect(field(WET_OBS).value).toBe("");
  expect(screen.getAllByText(MISSING_RAIN)).toHaveLength(2);
  type(REVIEW_MONTH, "2026-09");
  await waitFor(() => expect(field(RAIN_OBS).value).toBe("30.2"));
  expect(field(WET_OBS).value).toBe("");
  fireEvent.click(button(OBSERVED_BUTTON));
  await waitFor(() => expect(field(WET_OBS).value).toBe("22"));
  expect(sent).toHaveLength(0);
});

it("says that the rule is not confirmed, also when every reading is accepted", async () => {
  seasonSummary.mockReturnValue({
    unwrap: async () => ({ ...climateAnswer(), provisional: false }),
  });
  await open("climate-bulletin");
  type(REVIEW_MONTH, "2026-09");
  await waitFor(() => expect(field(RAIN_OBS).value).toBe("30.2"));
  expect(screen.queryByText(PROVISIONAL)).toBeNull();
  expect(screen.getByText(UNCONFIRMED_RULE)).toBeVisible();
});

it("preserves edits made while reading and drops an answer for the previous month", async () => {
  let finishOld: (value: unknown) => void = () => undefined;
  let finishNew: (value: unknown) => void = () => undefined;
  const old = new Promise((resolve) => {
    finishOld = resolve;
  });
  const current = new Promise((resolve) => {
    finishNew = resolve;
  });
  seasonSummary.mockImplementation(
    ({ query: { month } }: { query: { month: string } }) => ({
      unwrap: () => (month === "2026-09" ? old : current),
    })
  );
  await open("climate-bulletin");
  type(REVIEW_MONTH, "2026-09");
  type(REVIEW_MONTH, "2026-10");
  type(RAIN_OBS, "0");
  type(WET_OBS, "10");
  type(WET_OBS, "");
  await act(() => {
    finishNew(climateAnswer(50, 29));
  });
  expect(field(MAX_OBS).value).toBe("29");
  expect(field(RAIN_OBS).value).toBe("0");
  expect(field(WET_OBS).value).toBe("");
  await act(() => {
    finishOld(climateAnswer());
  });
  expect(field(MAX_OBS).value).toBe("29");
});

it.each([null, 1])(
  "compares a saved climate bulletin without changing it (published revision %s)",
  async (publishedRevision) => {
    seasonSummary.mockReturnValue({ unwrap: async () => climateAnswer() });
    stored = [
      {
        id: USER_ID,
        kind: "climate-bulletin",
        values: {
          ...emptyProduct("climate-bulletin", "2026-11-09"),
          month: "2026-09",
          verifyRainfallObserved: "30.20",
          verifyWetDaysObserved: "0",
        },
        revision: 1,
        publishedRevision,
        updatedAt: "2026-11-09T12:00:00Z",
      },
    ];
    await open("climate-bulletin");
    fireEvent.click(await screen.findByRole("button", { name: SAVED_CLIMATE }));
    await screen.findByText("Filled from the register: 92 of 92 days.");
    expect(
      screen.getByText(
        "Differs from the register: it gives 22 (92 of 92 days)."
      )
    ).toBeVisible();
    expect(field(RAIN_OBS).value).toBe("30.20");
    expect(field(MAX_OBS).value).toBe("");
    expect(sent).toHaveLength(0);
    if (publishedRevision)
      expect(
        screen.queryByRole("button", { name: OBSERVED_BUTTON })
      ).toBeNull();
  }
);

it("reports when the observed fields cannot be compared", async () => {
  seasonSummary.mockReturnValue({
    unwrap: () => Promise.reject(new Error("503")),
  });
  await open("climate-bulletin");
  type(REVIEW_MONTH, "2026-09");
  await waitFor(() =>
    expect(
      screen.getAllByText("The register could not be compared.")
    ).toHaveLength(4)
  );
  expect(field(RAIN_OBS).value).toBe("");
  expect(sent).toHaveLength(0);
});

it("skips the register comparison without draft permission", async () => {
  draftAccess.allowed = false;
  seasonSummary.mockReturnValue({
    unwrap: () => Promise.reject(new Error("403")),
  });
  await open("climate-bulletin");
  type(REVIEW_MONTH, "2026-09");
  expect(seasonSummary).not.toHaveBeenCalled();
  expect(screen.queryByText("The register could not be compared.")).toBeNull();
  expect(field(RAIN_OBS)).not.toHaveAttribute("aria-describedby");
  expect(field(RAIN_OBS).value).toBe("");
  expect(screen.queryByRole("button", { name: OBSERVED_BUTTON })).toBeNull();
  expect(button("Save draft")).toBeDisabled();
});
