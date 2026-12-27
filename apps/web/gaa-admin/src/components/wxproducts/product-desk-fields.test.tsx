import { SessionUserProvider } from "@barrelsgd/auth";
import type { StoredProduct } from "@barrelsgd/gms/products";
import {
  act,
  render as baseRender,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";
import { ProductDesk } from "./product-desk";

vi.mock("./eregister-access", () => ({
  useEregisterCan: () => () => true,
}));

const actions = vi.hoisted(() => ({
  astronomy: vi.fn(),
  tides: vi.fn(),
  current: vi.fn(),
  loadProductsAction: vi.fn(),
  loadProductHistoryAction: vi.fn(),
  previewProductAction: vi.fn(),
  saveProductAction: vi.fn(),
  previewProductPdfAction: vi.fn(),
  downloadProductPdfAction: vi.fn(),
}));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  almanacGetAstronomy: ({ query }: { query: { from: string } }) => ({
    unwrap: () => actions.astronomy(query.from),
  }),
  almanacGetTides: ({ query }: { query: { from: string } }) => ({
    unwrap: () => actions.tides(query.from),
  }),
  eregisterPublicCurrentConditions: () => ({ unwrap: actions.current }),
  useAuthGetEffectiveAccess: () => ({
    data: {
      is_superuser: false,
      all_scope_permission_keys: [],
      permission_keys: [],
    },
  }),
}));
vi.mock("@/app/(admin)/wxproducts/product-actions", () => actions);
vi.mock("./cap-forecast-picker", () => ({ CapForecastPicker: () => null }));
vi.mock("./warning-raised-note", () => ({ WarningRaisedNote: () => null }));

const WORDING = /^Weather wording$/u;
const WAVES_FROM_M = /^Waves from \(m\)/u;
const WAVES_TO_M = /^Waves to \(m\)/u;
const KNOTS = /Speed from \(kt\)/u;
const COLOUR_LEVEL = /Colour level/u;
const VALIDITY_TEXT = /Validity description/u;
const ARCHIVE_REFERENCE = /Archive reference/u;
const ALL_CLEAR_HELP = /All clear: the hazard has ended/u;
const ISSUE_DATE = /Issue date and time/u;
const EVENING_TAB = /^(?:Tonight|Day \d)$/u;
const OPEN_EVENING = /^Open Evening/u;
const OPEN_FLOOD = /^Open Flood/u;
const OPEN_MARINE = /^Open Marine/u;
const NEW_FLOOD = /^New Flood/u;
const CONFIRM = /I have checked/u;
const START_FROM = /^Start from /u;
const FILLED_FROM = /^Filled from/u;
const ANY_CHANGE_LINE = /Your change to the tides/u;
const THESE_TIMES = /^These times are for /u;
const NOT_NOON_TODAY = /not 12:00 on this day/u;
const WEATHER_SUMMARY = /Weather forecast/u;

function render(ui: ReactElement) {
  return baseRender(
    <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
      <SessionUserProvider
        user={{
          id: "u-1",
          email: "forecaster@gms.gd",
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
  vi.resetAllMocks();
  actions.astronomy.mockResolvedValue({ days: [], phases: [] });
  actions.tides.mockResolvedValue({ events: [] });
  actions.current.mockResolvedValue({ observation: null });
  actions.previewProductPdfAction.mockResolvedValue({
    ok: false,
    aborted: true,
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-09T16:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});
async function open(
  kinds: Parameters<typeof ProductDesk>[0]["kinds"],
  products: StoredProduct[] = []
) {
  actions.loadProductsAction.mockResolvedValue({ ok: true, products });
  render(<ProductDesk description="Test desk." kinds={kinds} title="Desk" />);
  const button = await screen.findByRole("button", {
    name: "Validate and preview",
  });
  await waitFor(() => expect(button).toBeEnabled());
}

function tideTable(date: string, time: string) {
  return {
    events: [
      {
        event_type: "HIGH",
        time_local: `${date}T${time}:00-04:00`,
        height_m_mllw: 0.6,
      },
    ],
  };
}

it("opens with editable sun and tide predictions without an unsaved change", async () => {
  actions.astronomy.mockResolvedValue({
    days: [
      { date: "2026-11-09", sunset: { local: "2026-11-09T17:41:00-04:00" } },
      { date: "2026-11-10", sunrise: { local: "2026-11-10T06:03:00-04:00" } },
    ],
    phases: [],
  });
  actions.tides.mockResolvedValue(tideTable("2026-11-09", "04:10"));
  await open(["morning"]);

  expect(
    await screen.findByText("Filled from the almanac (predicted)")
  ).toBeVisible();
  expect(screen.getByLabelText("Sunset today")).toHaveValue("17:41");
  expect(screen.getByLabelText("Sunrise tomorrow")).toHaveValue("06:03");
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:10");
  expect(screen.getByText("Predicted, not for navigation.")).toBeVisible();
  expect(screen.queryByText("Unsaved changes")).toBeNull();

  const sun = within(screen.getByRole("region", { name: "Astronomy fields" }));
  fireEvent.click(
    sun.getByRole("button", { name: "Fill again: sun and moon" })
  );
  expect(
    await sun.findByText("Filled from the almanac (predicted)")
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText("Sunset today"), {
    target: { value: "17:45" },
  });
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(actions.astronomy).toHaveBeenCalledTimes(2);
});

it("fills every evening period before its tab opens", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, `04:${date.slice(-2)}`)
  );
  await open(["evening"]);
  await waitFor(() => expect(actions.tides).toHaveBeenCalledTimes(5));
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:09");
  fireEvent.click(screen.getByRole("tab", { name: "Day 4" }));
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:13");
  expect(actions.tides).toHaveBeenCalledTimes(5);
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

it("replaces only the desk's tides on a change of issue date", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, `04:${date.slice(-2)}`)
  );
  await open(["marine"]);
  const time = screen.getByLabelText("Tide 1 time");
  await waitFor(() => expect(time).toHaveValue("04:09"));
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  const issue = screen.getByLabelText(ISSUE_DATE);
  fireEvent.change(issue, { target: { value: "2026-11-10T05:00" } });
  await waitFor(() => expect(time).toHaveValue("04:10"));
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  fireEvent.change(time, { target: { value: "06:30" } });
  fireEvent.change(issue, { target: { value: "2026-11-11T05:00" } });
  // A corrected time does not stay alone: the tides of a period go together.
  await waitFor(() => expect(time).toHaveValue("04:11"));
  expect(
    screen.getByText("Your change to the tides was for 10 Nov 2026.")
  ).toBeVisible();
});

const YOUR_CHANGE = "Your change to the tides was for 9 Nov 2026.";

function twoTides(date: string) {
  return {
    events: [
      {
        event_type: "HIGH",
        time_local: `${date}T04:00:00-04:00`,
        height_m_mllw: 0.6,
      },
      {
        event_type: "LOW",
        time_local: `${date}T10:00:00-04:00`,
        height_m_mllw: 0.1,
      },
    ],
  };
}

it("replaces all the tides of a period when one was corrected and the date changes", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    date === "2026-11-09" ? twoTides(date) : tideTable(date, "05:30")
  );
  await open(["marine"]);
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 2 time")).toHaveValue("10:00")
  );
  fireEvent.change(screen.getByLabelText("Tide 2 time"), {
    target: { value: "10:20" },
  });
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-10T05:00" },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("05:30")
  );
  expect(screen.getByLabelText("Tide 2 time")).toHaveValue("");
  expect(screen.getByText(YOUR_CHANGE)).toBeVisible();
});

/** A marine form of 9 Nov whose first tide was corrected; every date has its own time. */
async function openWithACorrectedTide() {
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, `04:${date.slice(-2)}`)
  );
  await open(["marine"]);
  const time = screen.getByLabelText("Tide 1 time");
  await waitFor(() => expect(time).toHaveValue("04:09"));
  fireEvent.change(time, { target: { value: "06:30" } });
  return {
    time,
    move: async (day: string) => {
      fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
        target: { value: `2026-11-${day}T05:00` },
      });
      await waitFor(() => expect(time).toHaveValue(`04:${day}`));
    },
  };
}

it("carries the line to every following date until a tide is edited", async () => {
  const { move, time } = await openWithACorrectedTide();
  await move("10");
  expect(screen.getByText(YOUR_CHANGE)).toBeVisible();
  await move("11");
  expect(screen.getByText(YOUR_CHANGE)).toBeVisible();
  fireEvent.change(time, { target: { value: "06:45" } });
  await move("12");
  expect(screen.queryByText(YOUR_CHANGE)).toBeNull();
  expect(
    screen.getByText("Your change to the tides was for 11 Nov 2026.")
  ).toBeVisible();
});

it("says that the table replaced a correction when its own date comes back", async () => {
  const { move } = await openWithACorrectedTide();
  await move("10");
  await move("09");
  expect(
    screen.getByText(
      "Your change to the tides for 9 Nov 2026 was replaced by the table."
    )
  ).toBeVisible();
});

it("still says so when React runs the read twice, as it does in development", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, `04:${date.slice(-2)}`)
  );
  actions.loadProductsAction.mockResolvedValue({ ok: true, products: [] });
  render(
    <StrictMode>
      <ProductDesk description="Test desk." kinds={["marine"]} title="Desk" />
    </StrictMode>
  );
  const time = await screen.findByLabelText("Tide 1 time");
  await waitFor(() => expect(time).toHaveValue("04:09"));
  fireEvent.change(time, { target: { value: "06:30" } });
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-10T05:00" },
  });
  await waitFor(() => expect(time).toHaveValue("04:10"));
  expect(screen.getByText(YOUR_CHANGE)).toBeVisible();
});

it("empties tides with a row taken out when the new date has no table and says so", async () => {
  actions.tides
    .mockResolvedValueOnce(twoTides("2026-11-09"))
    .mockResolvedValue({ events: [] });
  await open(["marine"]);
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 2 time")).toHaveValue("10:00")
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove tide 1" }));
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("10:00");
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-10T05:00" },
  });
  expect(await screen.findByText(YOUR_CHANGE)).toBeVisible();
  expect(
    await screen.findByText(
      "No tide predictions for 10 Nov 2026 in the table. Tide fields left empty."
    )
  ).toBeVisible();
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("");
});

it("empties corrected tides and still says so when the new table cannot be read", async () => {
  actions.tides
    .mockResolvedValueOnce(tideTable("2026-11-09", "04:09"))
    .mockRejectedValue(new Error("down"));
  await open(["marine"]);
  const time = screen.getByLabelText("Tide 1 time");
  await waitFor(() => expect(time).toHaveValue("04:09"));
  fireEvent.change(time, { target: { value: "06:30" } });
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-10T05:00" },
  });
  expect(await screen.findByText(YOUR_CHANGE)).toBeVisible();
  expect(
    await screen.findByText(
      "The tide table could not be read. Nothing was filled."
    )
  ).toBeVisible();
  expect(time).toHaveValue("");
});

it("never empties tides typed by hand from the start", async () => {
  actions.tides
    .mockResolvedValueOnce({ events: [] })
    .mockResolvedValue(tideTable("2026-11-10", "04:10"));
  await open(["marine"]);
  const time = screen.getByLabelText("Tide 1 time");
  await waitFor(() => expect(actions.tides).toHaveBeenCalledOnce());
  fireEvent.change(time, { target: { value: "06:30" } });
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-10T05:00" },
  });
  expect(
    await screen.findByText(
      "Tide slots already have values. Clear them to fill from the almanac."
    )
  ).toBeVisible();
  expect(time).toHaveValue("06:30");
  expect(screen.queryByText(ANY_CHANGE_LINE)).toBeNull();
});

it("empties nothing while the date is empty and keeps a correction when the same date returns", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, "04:09")
  );
  await open(["marine"]);
  const time = screen.getByLabelText("Tide 1 time");
  await waitFor(() => expect(time).toHaveValue("04:09"));
  const issue = screen.getByLabelText(ISSUE_DATE);
  fireEvent.change(issue, { target: { value: "" } });
  expect(time).toHaveValue("04:09");
  fireEvent.change(issue, { target: { value: "2026-11-09T05:00" } });
  expect(time).toHaveValue("04:09");
  fireEvent.change(time, { target: { value: "06:30" } });
  fireEvent.change(issue, { target: { value: "" } });
  expect(time).toHaveValue("06:30");
  expect(
    screen.getByRole("button", { name: "Fill again: tides" })
  ).toBeDisabled();
  fireEvent.change(issue, { target: { value: "2026-11-09T05:00" } });
  expect(time).toHaveValue("06:30");
  expect(screen.queryByText(ANY_CHANGE_LINE)).toBeNull();
});

it("leaves tides blank when the new date has no answer, even after a late reply", async () => {
  const late = Promise.withResolvers<ReturnType<typeof tideTable>>();
  actions.tides
    .mockResolvedValueOnce(tideTable("2026-11-09", "04:09"))
    .mockReturnValueOnce(late.promise);
  await open(["marine"]);
  const time = screen.getByLabelText("Tide 1 time");
  await waitFor(() => expect(time).toHaveValue("04:09"));
  const issue = screen.getByLabelText(ISSUE_DATE);
  fireEvent.change(issue, { target: { value: "2026-11-10T05:00" } });
  expect(time).toHaveValue("");
  fireEvent.change(issue, { target: { value: "2026-11-11T05:00" } });
  expect(
    await screen.findByText(
      "No tide predictions for 11 Nov 2026 in the table. Tide fields left empty."
    )
  ).toBeVisible();
  await act(async () => {
    late.resolve(tideTable("2026-11-10", "04:10"));
    await late.promise;
  });
  expect(time).toHaveValue("");
  fireEvent.change(issue, { target: { value: "" } });
  expect(
    screen.getByRole("button", { name: "Fill again: tides" })
  ).toBeDisabled();
  expect(actions.tides).toHaveBeenCalledTimes(3);
});

it("stops reading tides after the first save, keeps the saved values and says which day they are for", async () => {
  saveProducts();
  actions.tides.mockResolvedValue(tideTable("2026-11-09", "04:09"));
  await open(["marine"]);
  expect(await screen.findByDisplayValue("04:09")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  await waitFor(() => expect(screen.getByLabelText(ISSUE_DATE)).toBeEnabled());
  expect(screen.queryByText(THESE_TIMES)).toBeNull();
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-10T05:00" },
  });
  expect(actions.tides).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:09");
  expect(screen.getByText("These times are for 9 Nov 2026.")).toBeVisible();
});

/** A marine alert saved with its tides of 9 Nov, then moved to 10 Nov. */
async function savedAndMoved(tides: (date: string) => unknown) {
  saveProducts();
  actions.tides.mockImplementation(async (date: string) => tides(date));
  await open(["marine"]);
  await waitFor(() => expect(actions.tides).toHaveBeenCalled());
  await act(async () => undefined);
  return async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText("Draft saved.");
    await waitFor(() =>
      expect(screen.getByLabelText(ISSUE_DATE)).toBeEnabled()
    );
    fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
      target: { value: "2026-11-10T05:00" },
    });
  };
}

it("replaces saved tides on Fill again when a row equals the old table, and the line goes", async () => {
  const move = await savedAndMoved((date) =>
    tideTable(date, `04:${date.slice(-2)}`)
  );
  await move();
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:10")
  );
  expect(screen.queryByText(THESE_TIMES)).toBeNull();
  expect(screen.queryByText(ANY_CHANGE_LINE)).toBeNull();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
});

it("replaces all saved tides on Fill again and names a corrected one", async () => {
  const move = await savedAndMoved((date) =>
    date === "2026-11-09" ? twoTides(date) : tideTable(date, "05:30")
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 2 time")).toHaveValue("10:00")
  );
  fireEvent.change(screen.getByLabelText("Tide 2 time"), {
    target: { value: "10:20" },
  });
  await move();
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("05:30")
  );
  expect(screen.getByLabelText("Tide 2 time")).toHaveValue("");
  expect(screen.getByText(YOUR_CHANGE)).toBeVisible();
});

it("keeps saved tides when one was typed for the new date", async () => {
  const move = await savedAndMoved((date) =>
    date === "2026-11-09" ? twoTides(date) : tideTable(date, "05:30")
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 2 time")).toHaveValue("10:00")
  );
  await move();
  fireEvent.change(screen.getByLabelText("Tide 1 time"), {
    target: { value: "05:10" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  expect(
    await screen.findByText(
      "A tide was typed for this date, so these tides stay. Clear them to fill."
    )
  ).toBeVisible();
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("05:10");
  expect(screen.getByLabelText("Tide 2 time")).toHaveValue("10:00");
  expect(screen.queryByText(ANY_CHANGE_LINE)).toBeNull();
  expect(screen.getByText("These times are for 9 Nov 2026.")).toBeVisible();
});

it("keeps saved tides that do not come from the table", async () => {
  const move = await savedAndMoved((date) =>
    date === "2026-11-09" ? { events: [] } : tideTable(date, "04:10")
  );
  fireEvent.change(screen.getByLabelText("Tide 1 time"), {
    target: { value: "06:30" },
  });
  await move();
  expect(screen.getByText("These times are for 9 Nov 2026.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  expect(
    await screen.findByText(
      "These tides do not come from the table, so they stay. Clear them to fill."
    )
  ).toBeVisible();
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("06:30");
});

it("changes nothing and says so when the table of the old date cannot be read", async () => {
  let calls = 0;
  const move = await savedAndMoved((date) => {
    calls += 1;
    if (calls > 1 && date === "2026-11-09") throw new Error("down");
    return tideTable(date, `04:${date.slice(-2)}`);
  });
  await move();
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  expect(
    await screen.findByText(
      "The tide table could not be read. Nothing was filled."
    )
  ).toBeVisible();
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:09");
  expect(screen.getByText("These times are for 9 Nov 2026.")).toBeVisible();
});

function sunTable(from: string) {
  const next = new Date(`${from}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const tomorrow = next.toISOString().slice(0, 10);
  return {
    days: [
      {
        date: from,
        sunset: { local: `${from}T17:${from.slice(-2)}:00-04:00` },
      },
      {
        date: tomorrow,
        sunrise: { local: `${tomorrow}T06:${tomorrow.slice(-2)}:00-04:00` },
      },
    ],
    phases: [],
  };
}

/** Save a morning forecast of 9 Nov, then let the preview move it to 10 Nov. */
async function savedMorningMoved(typed?: Record<string, string>) {
  saveProducts();
  actions.astronomy.mockImplementation(async (from: string) => sunTable(from));
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, `04:${date.slice(-2)}`)
  );
  await open(["morning"]);
  await waitFor(() =>
    expect(screen.getByLabelText("Sunset today")).toHaveValue("17:09")
  );
  for (const [label, value] of Object.entries(typed ?? {}))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  await waitFor(() =>
    expect(screen.getByLabelText("Sunset today")).toBeEnabled()
  );
  previewAnswers({ issuedAt: "2026-11-10T07:00" });
  await previewAgain();
  await waitFor(() =>
    expect(screen.getAllByText(THESE_TIMES).length).toBeGreaterThan(0)
  );
}

it("replaces saved sun times that came from the table and names the typed ones", async () => {
  await savedMorningMoved({ "Sunrise tomorrow": "06:45" });
  const sun = within(screen.getByRole("region", { name: "Astronomy fields" }));
  expect(sun.getByText("These times are for 9 Nov 2026.")).toBeVisible();
  fireEvent.click(
    sun.getByRole("button", { name: "Fill again: sun and moon" })
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Sunset today")).toHaveValue("17:10")
  );
  expect(screen.getByLabelText("Sunrise tomorrow")).toHaveValue("06:45");
  expect(sun.getByText("Kept as typed: Sunrise tomorrow.")).toBeVisible();
});

it("drops the line when the times were typed after the date changed", async () => {
  await savedMorningMoved();
  const sun = within(screen.getByRole("region", { name: "Astronomy fields" }));
  expect(sun.getByText("These times are for 9 Nov 2026.")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Sunset today"), {
    target: { value: "17:30" },
  });
  expect(sun.getByText("These times are for 9 Nov 2026.")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Sunrise tomorrow"), {
    target: { value: "06:30" },
  });
  expect(sun.queryByText(THESE_TIMES)).toBeNull();
});

it("keeps a saved noon temperature of another day and says which day it is for", async () => {
  saveProducts();
  actions.current.mockResolvedValue(noon);
  await open(["midday"]);
  expect(await screen.findByDisplayValue("30.4")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  await waitFor(() => expect(screen.getByDisplayValue("30.4")).toBeEnabled());
  previewAnswers({ issuedAt: "2026-11-10T07:00" });
  await previewAgain();
  const weather = within(
    screen.getByRole("region", { name: "Weather fields" })
  );
  expect(
    await weather.findByText("This temperature is for 9 Nov 2026.")
  ).toBeVisible();
  fireEvent.click(
    weather.getByRole("button", { name: "Fill again: midday temperature" })
  );
  expect(await weather.findByText(NOT_NOON_TODAY)).toBeVisible();
  expect(screen.getByDisplayValue("30.4")).toBeVisible();
  expect(
    weather.getByText("This temperature is for 9 Nov 2026.")
  ).toBeVisible();
});

const TIDES_TO_CHECK = /^Tides to check: /u;
const DAY_1_TIDES = /Day 1.*Tides.* fields$/u;

it("names the days whose tides need a look, and drops them once read", async () => {
  actions.tides.mockImplementation((date: string) =>
    date === "2026-11-12"
      ? Promise.reject(new Error("down"))
      : Promise.resolve(
          date === "2026-11-09" ? { events: [] } : tideTable(date, "04:10")
        )
  );
  await open(["evening"]);
  const line = await screen.findByText(
    "Tides to check: Tonight, Day 3. Open the day and use Fill again."
  );
  expect(line).toHaveAttribute("aria-live", "polite");
  expect(line.compareDocumentPosition(screen.getByRole("tablist"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, "04:10")
  );
  fireEvent.click(screen.getByRole("tab", { name: "Day 3" }));
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  await screen.findByText(
    "Tides to check: Tonight. Open the day and use Fill again."
  );
  fireEvent.click(screen.getByRole("tab", { name: "Tonight" }));
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  await waitFor(() => expect(screen.queryByText(TIDES_TO_CHECK)).toBeNull());
});

it("still names a day whose saved tides were emptied because its new date has no table", async () => {
  saveProducts();
  actions.tides.mockImplementation(async (date: string) =>
    date === "2026-11-20" ? { events: [] } : tideTable(date, "04:10")
  );
  await open(["evening"]);
  await waitFor(() => expect(actions.tides).toHaveBeenCalledTimes(5));
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Day 1" })).toBeEnabled()
  );
  previewAnswers({ day1Date: "2026-11-20" });
  await previewAgain();
  fireEvent.click(screen.getByRole("tab", { name: "Day 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("")
  );
  const tides = within(screen.getByRole("region", { name: DAY_1_TIDES }));
  expect(
    tides.getByText(
      "No tide predictions for 20 Nov 2026 in the table. Tide fields left empty."
    )
  ).toBeVisible();
  expect(tides.queryByText(FILLED_FROM)).toBeNull();
  expect(
    screen.getByText("Tides to check: Day 1. Open the day and use Fill again.")
  ).toBeVisible();
});

it("names a day whose saved tides belong to another date", async () => {
  saveProducts();
  actions.tides.mockImplementation(async (date: string) =>
    tideTable(date, "04:10")
  );
  await open(["evening"]);
  await waitFor(() => expect(actions.tides).toHaveBeenCalledTimes(5));
  expect(screen.queryByText(TIDES_TO_CHECK)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Day 1" })).toBeEnabled()
  );
  previewAnswers({ day1Date: "2026-11-12" });
  await previewAgain();
  expect(
    await screen.findByText(
      "Tides to check: Day 1. Open the day and use Fill again."
    )
  ).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Day 1" }));
  expect(screen.getByText("These times are for 10 Nov 2026.")).toBeVisible();
});

it("drops a late table after an edit, even if the typed value was cleared", async () => {
  const late = Promise.withResolvers<ReturnType<typeof tideTable>>();
  actions.tides.mockReturnValue(late.promise);
  await open(["morning"]);
  expect(actions.tides).toHaveBeenCalledOnce();
  const time = screen.getByLabelText("Tide 1 time");
  fireEvent.change(time, { target: { value: "06:30" } });
  fireEvent.change(time, { target: { value: "" } });
  await act(async () => {
    late.resolve(tideTable("2026-11-09", "04:10"));
    await late.promise;
  });
  expect(time).toHaveValue("");
  expect(screen.queryByDisplayValue("04:10")).toBeNull();
  expect(
    screen.getByText(
      "Not filled: the form changed while the tide table was read. Use Fill again."
    )
  ).toBeVisible();
});

it("still fills the tides while the forecaster writes elsewhere", async () => {
  const late = Promise.withResolvers<ReturnType<typeof tideTable>>();
  actions.tides.mockReturnValue(late.promise);
  await open(["marine"]);
  const synopsis = screen.getByLabelText("Synopsis *");
  fireEvent.change(synopsis, { target: { value: "High seas" } });
  fireEvent.change(screen.getByLabelText("Issue / revision note"), {
    target: { value: "First issue" },
  });
  await act(async () => {
    late.resolve(tideTable("2026-11-09", "04:10"));
    await late.promise;
  });
  expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:10");
  expect(synopsis).toHaveValue("High seas");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
});

const PREVIEW = { name: "Validate and preview" };

/** The next preview answers like FastAPI: it hands back the derived tide text. */
function previewAnswers(...changes: Record<string, string>[]) {
  for (const change of changes)
    actions.previewProductAction.mockImplementationOnce(
      async ({ values }: { values: Record<string, string> }) => ({
        ok: true,
        preview: { values: { ...values, ...change }, errors: [], warnings: [] },
      })
    );
  actions.previewProductAction.mockImplementation(
    async ({ values }: { values: Record<string, string> }) => ({
      ok: true,
      preview: { values, errors: [], warnings: [] },
    })
  );
}

async function previewAgain() {
  const button = await screen.findByRole("button", PREVIEW);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
}

it("sends no old tide text after the morning date changed and the table has no answer", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    date === "2026-11-09" ? tideTable(date, "04:09") : { events: [] }
  );
  previewAnswers({
    issuedAt: "2026-11-10T07:00",
    highTides: "04:09 (2 ft)",
    lowTides: "",
  });
  await open(["morning"]);
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:09")
  );
  await previewAgain();
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("")
  );
  await previewAgain();
  expect(actions.previewProductAction).toHaveBeenCalledTimes(2);
  const sent = actions.previewProductAction.mock.calls[1]?.[0].values;
  expect(sent.tide1Time).toBe("");
  expect(sent.highTides).toBe("");
  expect(sent.lowTides).toBe("");
});

it("sends no old tide text for Day 1 after its date changed and the table has no answer", async () => {
  actions.tides.mockImplementation(async (date: string) =>
    date === "2026-11-12" ? { events: [] } : tideTable(date, "04:10")
  );
  previewAnswers({
    day1Date: "2026-11-12",
    day1HighTides: "04:10 (2 ft)",
    day1LowTides: "",
  });
  await open(["evening"]);
  await waitFor(() => expect(actions.tides).toHaveBeenCalledTimes(5));
  await previewAgain();
  await waitFor(() => expect(actions.tides).toHaveBeenCalledWith("2026-11-12"));
  fireEvent.click(screen.getByRole("tab", { name: "Day 1" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("")
  );
  await previewAgain();
  const sent = actions.previewProductAction.mock.calls[1]?.[0].values;
  expect(sent.day1Tide1Time).toBe("");
  expect(sent.day1HighTides).toBe("");
  expect(sent.day1LowTides).toBe("");
  // Other days keep what they have.
  expect(sent.day2Tide1Time).toBe("04:10");
});

it("starts a copy with no tide text of the earlier forecast", async () => {
  previewAnswers();
  await open(
    ["morning"],
    [
      {
        id: "morning-earlier",
        kind: "morning",
        revision: 2,
        publishedRevision: 2,
        updatedAt: "2026-11-08T07:00:00-04:00",
        values: {
          issuedAt: "2026-11-08T07:00",
          summary: "Copied wording.",
          tide1Type: "High",
          tide1Time: "05:50",
          highTides: "05:50",
          lowTides: "",
        },
      },
    ]
  );
  fireEvent.click(screen.getByRole("button", { name: START_FROM }));
  expect(screen.getByLabelText(WEATHER_SUMMARY)).toHaveValue("Copied wording.");
  await previewAgain();
  const sent = actions.previewProductAction.mock.calls[0]?.[0].values;
  expect(sent.highTides ?? "").toBe("");
  expect(sent.lowTides ?? "").toBe("");
});

it("opens an issued bulletin without filling its empty tide fields", async () => {
  await open(["marine"], [bulletin("marine", "1", "01:00")]);
  actions.tides.mockClear();
  fireEvent.click(screen.getByRole("button", { name: OPEN_MARINE }));
  expect(screen.getByLabelText(ISSUE_DATE)).toHaveValue("2026-11-09T01:00");
  expect(actions.tides).not.toHaveBeenCalled();
});

const noon = {
  observation: {
    station_id: "78958",
    observed_at: "2026-11-09T16:00:00Z",
    status: "accepted",
    temperature_c: 30.4,
  },
};

it("opens with the accepted noon temperature for that day", async () => {
  actions.current.mockResolvedValue(noon);
  await open(["midday"]);
  expect(await screen.findByDisplayValue("30.4")).toBeVisible();
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

it("offers a retry for a missing noon reading and keeps a typed temperature", async () => {
  await open(["midday"]);
  expect(
    await screen.findByText(
      "No accepted observation from the last 7 days is in the register."
    )
  ).toBeVisible();
  actions.current.mockResolvedValue(noon);
  const weather = within(
    screen.getByRole("region", { name: "Weather fields" })
  );
  const retry = weather.getByRole("button", {
    name: "Fill again: midday temperature",
  });
  fireEvent.click(retry);
  const temperature = await screen.findByDisplayValue("30.4");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  fireEvent.change(temperature, { target: { value: "31" } });
  fireEvent.click(retry);
  expect(
    await screen.findByText(
      "Nothing to fill: the midday temperature already has a value."
    )
  ).toBeVisible();
  expect(temperature).toHaveValue(31);
});

it("picks several weather types with coverage and writes an editable sentence", async () => {
  await open(["morning"]);
  const weather = screen.getByRole("group", { name: "Weather type" });
  fireEvent.click(
    within(weather).getByRole("checkbox", { name: "Light showers" })
  );
  fireEvent.change(within(weather).getByLabelText("Light showers: coverage"), {
    target: { value: "scattered" },
  });
  fireEvent.click(
    within(weather).getByRole("checkbox", { name: "Saharan dust haze" })
  );
  const wording = screen.getByLabelText(WORDING);
  expect(wording).toHaveValue("Saharan dust haze and scattered light showers.");
  // A reworded sentence is left alone when the selection changes.
  fireEvent.change(wording, { target: { value: "Hazy, a few showers." } });
  fireEvent.click(within(weather).getByRole("checkbox", { name: "Haze" }));
  expect(wording).toHaveValue("Hazy, a few showers.");
  // Haze takes no coverage word.
  expect(within(weather).queryByLabelText("Haze: coverage")).toBeNull();
});

it("shows the marine forecast in knots with the wave range on one line", async () => {
  await open(["morning", "marine-forecast"]);
  fireEvent.click(screen.getByRole("tab", { name: "Marine forecast" }));
  expect(await screen.findByLabelText(KNOTS)).toBeInTheDocument();
  const from = screen.getByLabelText(WAVES_FROM_M);
  const to = screen.getByLabelText(WAVES_TO_M);
  expect(from.closest("fieldset")).toBe(to.closest("fieldset"));
  fireEvent.change(from, { target: { value: "1.5" } });
  fireEvent.change(to, { target: { value: "2.5" } });
  // Entered in metres, as stored; feet as the hint.
  expect(from).toHaveValue(1.5);
  expect(screen.getByText("Waves ≈ 5–8 ft")).toBeInTheDocument();
  const astronomy = screen.getByRole("region", { name: "Astronomy fields" });
  expect(within(astronomy).getByLabelText("Moonrise")).toHaveAttribute(
    "type",
    "time"
  );
  expect(
    within(astronomy).getByLabelText("Next principal phase date")
  ).toHaveAttribute("type", "date");
});

function bulletin(
  kind: "flood" | "marine",
  bulletinNumber: string,
  time: string,
  notice = "Advisory"
): StoredProduct {
  return {
    id: `${kind}-${bulletinNumber}`,
    kind,
    revision: 1,
    publishedRevision: 1,
    updatedAt: `2026-11-09T${time}:00-04:00`,
    values: {
      issuedAt: `2026-11-09T${time}`,
      validTo: "2026-11-09T15:00",
      bulletinNumber,
      notice,
    },
  };
}

it("hides an alert's level and validity text and proposes the next number", async () => {
  await open(["marine"], [bulletin("marine", "2", "01:00")]);
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("3")
  );
  expect(screen.queryByLabelText(COLOUR_LEVEL)).toBeNull();
  expect(screen.queryByLabelText(VALIDITY_TEXT)).toBeNull();
  expect(screen.queryByLabelText(ARCHIVE_REFERENCE)).toBeNull();
  expect(screen.getByLabelText("Bulletin purpose *")).toBeInTheDocument();
  expect(screen.getByText(ALL_CLEAR_HELP)).toBeInTheDocument();
});

it("offers a new flood the next number without an unsaved change, and a stored one keeps its own", async () => {
  const user = userEvent.setup();
  await open(["flood"], [bulletin("flood", "4", "11:00")]);
  expect(screen.getByLabelText(ISSUE_DATE)).toHaveValue("");
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("5")
  );
  expect(screen.queryByText("Unsaved changes")).toBeNull();

  await user.click(screen.getByRole("button", { name: OPEN_FLOOD }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-09T16:00" },
  });
  expect(screen.getByLabelText("Bulletin number")).toHaveValue("4");
});

it("updates the Small Craft number and keeps the text, focus and discard guard", async () => {
  const user = userEvent.setup();
  await open(
    ["marine", "flood"],
    [bulletin("marine", "2", "11:00"), bulletin("marine", "1", "01:00")]
  );
  const issue = screen.getByLabelText(ISSUE_DATE);
  const number = screen.getByLabelText("Bulletin number");
  expect(issue).toHaveValue("2026-11-09T05:00");
  await waitFor(() => expect(number).toHaveValue("2"));
  await user.type(screen.getByLabelText("Synopsis *"), "High seas");
  await user.click(issue);
  fireEvent.change(issue, { target: { value: "2026-11-09T12:00" } });
  expect(number).toHaveValue("3");
  expect(issue).toHaveFocus();
  expect(screen.getByLabelText("Synopsis *")).toHaveValue("High seas");
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Flood / Heavy Rain" }));
  expect(
    await screen.findByText("Discard unsaved changes?")
  ).toBeInTheDocument();
});

it("starts at 1 after an All clear even before its expiry", async () => {
  await open(
    ["marine"],
    [
      bulletin("marine", "2", "11:00", "All clear"),
      bulletin("marine", "1", "01:00"),
    ]
  );
  const number = screen.getByLabelText("Bulletin number");
  await waitFor(() => expect(number).toHaveValue("2"));
  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-09T12:00" },
  });
  expect(number).toHaveValue("1");
});

it("restarts after expiry and uses the opening time again when cleared", async () => {
  await open(["marine"], [bulletin("marine", "2", "01:00")]);
  const issue = screen.getByLabelText(ISSUE_DATE);
  const number = screen.getByLabelText("Bulletin number");
  await waitFor(() => expect(number).toHaveValue("3"));
  fireEvent.change(issue, { target: { value: "2026-11-09T16:00" } });
  expect(number).toHaveValue("1");
  vi.setSystemTime(new Date("2026-11-09T20:00:00Z"));
  fireEvent.change(issue, { target: { value: "" } });
  expect(number).toHaveValue("3");
});

it("keeps a typed number when the time changes and offers one again once it is cleared", async () => {
  const user = userEvent.setup();
  await open(["marine"], [bulletin("marine", "2", "11:00")]);
  const issue = screen.getByLabelText(ISSUE_DATE);
  const number = screen.getByLabelText("Bulletin number");
  await waitFor(() => expect(number).toHaveValue("1"));
  await user.clear(number);
  await user.type(number, "7");
  fireEvent.change(issue, { target: { value: "2026-11-09T12:00" } });
  expect(number).toHaveValue("7");
  await user.clear(number);
  fireEvent.change(issue, { target: { value: "2026-11-09T13:00" } });
  expect(number).toHaveValue("3");
});

it.each([
  ["1e20", "100000000000000000000"],
  ["12345678901234567", "12345678901234568"],
])("opens when the last published number is %s", async (last, offered) => {
  await open(["flood"], [bulletin("flood", last, "11:00")]);
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue(offered)
  );
});

it("keeps a typed number that matches an offer the desk skipped", async () => {
  await open(["flood"], [bulletin("flood", "4", "11:00")]);
  const issue = screen.getByLabelText(ISSUE_DATE);
  const number = screen.getByLabelText("Bulletin number");
  await waitFor(() => expect(number).toHaveValue("5"));
  fireEvent.change(number, { target: { value: "1" } });
  fireEvent.change(issue, { target: { value: "2026-11-09T16:00" } });
  fireEvent.change(issue, { target: { value: "2026-11-09T12:00" } });
  expect(number).toHaveValue("1");
});

it("keeps a typed number that equals the one the desk wrote last", async () => {
  await open(["flood"], [bulletin("flood", "4", "11:00")]);
  const issue = screen.getByLabelText(ISSUE_DATE);
  const number = screen.getByLabelText("Bulletin number");
  await waitFor(() => expect(number).toHaveValue("5"));
  fireEvent.change(number, { target: { value: "7" } });
  fireEvent.change(issue, { target: { value: "2026-11-09T16:00" } });
  fireEvent.change(number, { target: { value: "5" } });
  fireEvent.change(issue, { target: { value: "2026-11-09T16:01" } });
  expect(number).toHaveValue("5");
  fireEvent.change(number, { target: { value: "" } });
  fireEvent.change(issue, { target: { value: "2026-11-09T16:02" } });
  expect(number).toHaveValue("1");
});

it("offers no number from before while the list loads after a publication", async () => {
  saveProducts();
  actions.previewProductAction.mockImplementation(async ({ values }) => ({
    ok: true,
    preview: { values, errors: [], warnings: [] },
  }));
  await open(["flood"], [bulletin("flood", "4", "11:00")]);
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("5")
  );
  let loaded: (result: unknown) => void = () => undefined;
  actions.loadProductsAction.mockReturnValueOnce(
    new Promise((resolve) => {
      loaded = resolve;
    })
  );
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: CONFIRM }));
  fireEvent.click(screen.getByRole("button", { name: "Publish to GMS" }));
  await waitFor(() =>
    expect(actions.loadProductsAction).toHaveBeenCalledTimes(2)
  );
  fireEvent.click(screen.getByRole("button", { name: NEW_FLOOD }));
  expect(screen.getByLabelText("Bulletin number")).toHaveValue("");
  loaded({
    ok: true,
    products: [
      bulletin("flood", "5", "11:59"),
      bulletin("flood", "4", "11:00"),
    ],
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("6")
  );
});

it("shows the number warning before confirmation until the alert changes", async () => {
  const warning =
    "The last Flood Bulletin was number 5. Check the number of this one.";
  actions.previewProductAction.mockImplementation(async ({ values }) => ({
    ok: true,
    preview: { values, errors: [], warnings: [warning] },
  }));
  await open(["flood"], [bulletin("flood", "4", "11:00")]);
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("5")
  );
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  const region = await screen.findByRole("region", {
    name: "Publication preview",
  });
  const message = within(region).getByText(warning);
  const confirm = within(region).getByRole("checkbox", { name: CONFIRM });
  expect(message).toBeVisible();
  expect(message.compareDocumentPosition(confirm)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  const publish = screen.getByRole("button", { name: "Publish to GMS" });
  expect(publish).toBeDisabled();
  fireEvent.click(confirm);
  expect(publish).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Bulletin number"), {
    target: { value: "6" },
  });
  expect(screen.queryByText(warning)).toBeNull();
  expect(publish).toBeDisabled();
});

function saveProducts() {
  actions.saveProductAction.mockImplementation(
    async ({ action, id, kind, values }) => ({
      ok: true,
      product: {
        id,
        kind,
        revision: 1,
        publishedRevision: action === "publish" ? 1 : null,
        updatedAt: "2026-11-09T12:00:00-04:00",
        values,
      },
    })
  );
}

it("follows the time in a saved draft and shows the new number as unsaved", async () => {
  const user = userEvent.setup();
  saveProducts();
  await open(
    ["marine"],
    [bulletin("marine", "2", "11:00"), bulletin("marine", "1", "01:00")]
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("2")
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Draft saved.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText(ISSUE_DATE)).toBeEnabled());
  expect(screen.queryByText("Unsaved changes")).toBeNull();

  fireEvent.change(screen.getByLabelText(ISSUE_DATE), {
    target: { value: "2026-11-09T12:00" },
  });
  expect(screen.getByLabelText("Bulletin number")).toHaveValue("3");
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
});

it("does not fill a cleared number again when the draft is saved", async () => {
  const user = userEvent.setup();
  saveProducts();
  await open(["marine"], [bulletin("marine", "2", "01:00")]);
  await user.clear(screen.getByLabelText("Bulletin number"));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Draft saved.")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText(ISSUE_DATE)).toBeEnabled());
  expect(screen.getByLabelText("Bulletin number")).toHaveValue("");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

it("keeps the number while older pages of the archive are read", async () => {
  const user = userEvent.setup();
  const newest = Array.from({ length: 50 }, (_, index) => ({
    ...bulletin("marine", "2", "01:00"),
    id: `newest-${index}`,
  }));
  await open(["marine"], newest);
  await waitFor(() =>
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("3")
  );
  actions.loadProductsAction.mockResolvedValue({ ok: true, products: [] });
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(
    await screen.findByText("No saved products on this page.")
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Bulletin number")).toHaveValue("3");
});

it.each(["error", "rejection"])(
  "forgets the newest page after publication and a reload %s",
  async (failure) => {
    saveProducts();
    actions.previewProductAction.mockImplementation(async ({ values }) => ({
      ok: true,
      preview: { values, errors: [], warnings: [] },
    }));
    await open(["flood"], [bulletin("flood", "4", "11:00")]);
    await waitFor(() =>
      expect(screen.getByLabelText("Bulletin number")).toHaveValue("5")
    );
    const error = "Could not load products.";
    if (failure === "error") {
      actions.loadProductsAction.mockResolvedValueOnce({ ok: false, error });
    } else {
      actions.loadProductsAction.mockRejectedValueOnce(new Error(error));
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Validate and preview" })
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: CONFIRM }));
    fireEvent.click(screen.getByRole("button", { name: "Publish to GMS" }));
    await screen.findByText(error);
    expect(actions.previewProductAction).toHaveBeenCalledWith(
      expect.objectContaining({
        id: actions.saveProductAction.mock.calls[0]?.[0].id,
      }),
      expect.objectContaining({ id: "u-1" })
    );
    fireEvent.click(screen.getByRole("button", { name: NEW_FLOOD }));
    expect(screen.getByLabelText("Bulletin number")).toHaveValue("");
  }
);

it("offers no number while the last issues are unknown", async () => {
  actions.loadProductsAction.mockResolvedValue({
    ok: false,
    error: "Could not load products.",
  });
  render(
    <ProductDesk description="Test desk." kinds={["flood"]} title="Desk" />
  );
  await screen.findByText("Could not load products.");
  expect(screen.getByLabelText("Bulletin number")).toHaveValue("");
});

it("shows the date and the hours each evening tab covers", async () => {
  await open(["evening"]);
  const tab = (name: string) => screen.getByRole("tab", { name });
  await waitFor(() => expect(tab("Tonight")).toBeEnabled());
  // Issued on Monday 9 November 2026.
  expect(tab("Tonight")).toHaveAccessibleDescription("6 PM to 7 AM");
  expect(tab("Day 1")).toHaveAccessibleDescription("Tue 10 Nov 7 AM to 7 AM");
  expect(tab("Day 4")).toHaveAccessibleDescription("Fri 13 Nov 7 AM to 7 AM");
  expect(tab("Day 1")).toHaveTextContent("Day 1, Tue 10 Nov7 AM to 7 AM");
});

it("describes an evening tab only by the date and hours on the page", async () => {
  const described = () =>
    screen
      .getAllByRole("tab", { name: EVENING_TAB })
      .map((item) => item.getAttribute("aria-describedby"));
  await open(
    ["evening"],
    [
      {
        id: "undated",
        kind: "evening",
        revision: 1,
        publishedRevision: null,
        updatedAt: "2026-11-09T18:00:00-04:00",
        values: { issuedAt: "", summary: "No issue date." },
      },
    ]
  );
  const ids = described().flatMap((value) => value?.split(" ") ?? []);
  expect(ids).toHaveLength(9);
  for (const id of ids) expect(document.getElementById(id)).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: OPEN_EVENING }));
  expect(screen.getByRole("tab", { name: "Day 1" }).textContent).toBe("Day 1");
  expect(described()).toEqual([null, null, null, null, null]);
});

it("names the next year on the evening tabs of 31 December", async () => {
  vi.setSystemTime(new Date("2026-12-31T22:00:00Z"));
  await open(["evening"]);
  expect(screen.getByRole("tab", { name: "Day 1" })).toHaveTextContent(
    "Day 1, Fri 1 Jan7 AM to 7 AM"
  );
});

it("closes the question about the chance of rain when tides arrive meanwhile", async () => {
  actions.previewProductAction.mockImplementation(async ({ values }) => ({
    ok: true,
    preview: { values, errors: [], checked_at: "2026-11-09T16:00:00Z" },
  }));
  await open(["morning"]);
  fireEvent.click(screen.getByRole("button", { name: "Validate and preview" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: CONFIRM }));
  let answer: () => void = () => undefined;
  actions.tides.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = () => resolve(tideTable("2026-11-09", "04:10"));
    })
  );
  fireEvent.click(screen.getByRole("button", { name: "Fill again: tides" }));
  fireEvent.click(screen.getByRole("button", { name: "Publish to GMS" }));
  await screen.findByRole("alertdialog");
  answer();
  await waitFor(() =>
    expect(screen.getByLabelText("Tide 1 time")).toHaveValue("04:10")
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(actions.saveProductAction).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Publish to GMS" })).toBeDisabled();
});
