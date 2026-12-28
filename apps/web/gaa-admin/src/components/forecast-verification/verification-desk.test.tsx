import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { VerificationDesk } from "./verification-desk";

const RE_FORECASTER = /forecaster/iu;
const RE_WAITING = /12 days are left out/u;
const RE_NO_MATCH = /No forecast was matched/u;
const RE_DAILY = /^Daily forecast/u;
const RE_DAY = /^2026-12-20/u;
const RE_MAXIMUM = /^Maximum/u;
const RE_TONIGHT = /^Minimum, Tonight/u;
const ONLY_40 = /^40$/u;
const RE_NIGHT = /^Minimum, 7 AM/u;
const RE_SHARED = /share 23 of 24/u;
const RE_WINDOW = /Window/u;
const BASE = "http://localhost";
const ORG = {
  joined_at: "2026-01-01T00:00:00Z",
  membership_id: "m1",
  organisation: {
    id: "org1",
    kind: "client",
    name: "GAA",
    slug: "gaa",
    status: "active",
  },
  role: "member",
  status: "active",
};

const value = {
  bias: 1,
  compared_days: 1,
  compared_mae: 1,
  compared_small_sample: true,
  days: 1,
  mae: 1,
  persistence_mae: 2,
  rmse: 1,
  share_within: 1,
  skill: 0.5,
  small_sample: true,
  within: 2,
};
const rain = {
  correct_negatives: 0,
  csi: 1,
  days: 1,
  false_alarm_rate: null,
  false_alarm_ratio: 0,
  false_alarms: 0,
  frequency_bias: 1,
  hit_rate: 1,
  hits: 1,
  misses: 0,
  peirce: null,
  small_sample: true,
};
const none = {
  ...value,
  bias: null,
  days: 0,
  mae: null,
  rmse: null,
  share_within: null,
  skill: null,
};

const report = {
  basis: "One station against a national forecast.",
  days: [
    {
      day: "2026-12-20",
      ecmwf_reference: null,
      forecast_max_c: 31,
      forecast_min_c: null,
      forecast_published_at: "2026-12-19T22:00:00Z",
      forecast_rain: true,
      forecast_revision: 1,
      max_abs_error_c: 1,
      min_abs_error_c: null,
      observed_max_c: 30,
      observed_min_c: null,
      observed_rain_mm: 2.4,
      rain_outcome: "hit",
      forecast_tonight_min_c: 23,
      observed_tonight_min_c: 23.4,
      reference: null,
      wind: {
        direction_right: true,
        error_kt: -3,
        forecast_from_deg: 90,
        forecast_gust_kt: null,
        forecast_max_kt: null,
        forecast_min_kt: 10,
        forecast_to_deg: null,
        observed_dir_deg: 100,
        observed_gust_kt: null,
        observed_hours: 24,
        observed_max_kt: 13,
        observed_mean_kt: 8,
      },
    },
  ] as const,
  end: "2026-12-20",
  start: "2026-12-14",
  station_id: "78958",
  summary: {
    correct_negatives: 0,
    days_with_forecast: 1,
    ecmwf_reference: null,
    false_alarm_ratio: 0,
    false_alarms: 0,
    hit_rate: 1,
    hits: 1,
    csi: 1,
    max_mae_c: 1,
    max_scored_days: 1,
    measures: {
      maximum_c: value,
      minimum_c: none,
      rain,
      rain_compared: { persistence: rain, published: rain },
      rain_not_given_days: 4,
      rain_shared_hours: 23,
      // Many days, but one with persistence: the skill rests on that one.
      tonight_minimum_c: {
        ...value,
        bias: -0.04,
        days: 40,
        small_sample: false,
      },
      wind_direction: {
        days: 1,
        share_right: 1,
        small_sample: true,
        within: 20,
      },
      wind_kt: { ...value, within: 5 },
    },
    min_mae_c: null,
    min_scored_days: 0,
    misses: 0,
    rain_scored_days: 1,
    reference: null,
  },
};

let orgs: unknown[] = [ORG];
let status = 200;
let body: object = report;
let lastDays: string | null = null;
let lastOrg: string | null = null;

const server = setupServer(
  http.get(`${BASE}/api/v1/organisations/mine`, () => HttpResponse.json(orgs)),
  http.get(`${BASE}/api/v1/forecast-verification/org/mbia`, ({ request }) => {
    lastDays = new URL(request.url).searchParams.get("days");
    lastOrg = request.headers.get("x-barrels-organisation");
    return status === 200
      ? HttpResponse.json(body)
      : HttpResponse.json({ detail: "no" }, { status });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  orgs = [ORG];
  status = 200;
  body = report;
  lastDays = null;
  lastOrg = null;
});
afterAll(() => server.close());

function renderDesk() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <VerificationDesk />
    </QueryClientProvider>
  );
}

describe("VerificationDesk", () => {
  it("shows the scores and the daily row, with a missing value as No value", async () => {
    renderDesk();
    expect(
      await screen.findByText("One station against a national forecast.")
    ).toBeInTheDocument();
    expect(screen.getByText("Hit")).toBeInTheDocument();
    expect(
      screen.getByText("Rain hit rate (POD)").nextSibling
    ).toHaveTextContent("100%");
    expect(screen.getAllByText("No value").length).toBeGreaterThan(0);
    expect(screen.queryByText(RE_FORECASTER)).not.toBeInTheDocument();
    expect(lastOrg).toBe("org1");
    expect(lastDays).toBe("30");
  });

  it("shows the headline and daily rows with a successful older API response", async () => {
    const { measures: _measures, ...summary } = report.summary;
    const [
      {
        forecast_tonight_min_c: _forecastTonight,
        observed_tonight_min_c: _observedTonight,
        wind: _wind,
        ...day
      },
    ] = report.days;
    body = { ...report, days: [day], summary };
    renderDesk();
    expect(await screen.findByText("Days with a forecast")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: RE_DAY })).toHaveTextContent("Hit");
    expect(
      screen.queryByRole("heading", { name: "Measures" })
    ).not.toBeInTheDocument();
  });

  it.each([
    { observed: 17, required: 18 },
    { observed: 18, required: 19 },
  ])(
    "marks the daily wind unscored with $observed of $required approved hours",
    async ({ observed, required }) => {
      const [day] = report.days;
      body = {
        ...report,
        days: [
          {
            ...day,
            wind: {
              ...day.wind,
              direction_right: null,
              error_kt: null,
              forecast_max_kt: 15,
              observed_hours: observed,
              observed_max_kt: 15,
              required_hours: required,
            },
          },
        ],
      };
      renderDesk();
      const row = await screen.findByRole("row", { name: RE_DAY });
      expect(
        within(row).getByRole("cell", {
          name: `15 / 15 (${observed} of ${required} approved hours, not scored)`,
        })
      ).toBeInTheDocument();
    }
  );

  it("shows each measure with its days, and the wind of the day", async () => {
    renderDesk();
    const row = await screen.findByRole("row", { name: RE_MAXIMUM });
    expect(row).toHaveTextContent("1 (few)");
    expect(row).toHaveTextContent("100% within 2 °C");
    expect(row).toHaveTextContent("0.50");
    expect(screen.getByRole("row", { name: RE_NIGHT })).toHaveTextContent(
      "No value"
    );
    const tonight = screen.getByRole("row", { name: RE_TONIGHT });
    expect(tonight).toHaveTextContent("0.0 °C");
    const cells = within(tonight).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent(ONLY_40);
    expect(cells.at(-1)).toHaveTextContent("1 (few)");
    expect(tonight).not.toHaveTextContent("-0.0");
    // A single forecast speed stands for the upper end of the range.
    expect(screen.getByText("10 / 13")).toBeInTheDocument();
    expect(screen.getByText(RE_SHARED)).toHaveTextContent("forecast: 4.");
  });

  it("shows the approved wind hours before the window closes", async () => {
    const [day] = report.days;
    body = {
      ...report,
      days: [
        {
          ...day,
          wind: {
            ...day.wind,
            direction_right: null,
            error_kt: null,
            observed_hours: 19,
            window_complete: false,
          },
        },
      ],
    };
    renderDesk();
    const row = await screen.findByRole("row", { name: RE_DAY });
    expect(
      within(row).getByRole("cell", {
        name: "10 / 13 (19 approved hours, window still open)",
      })
    ).toBeInTheDocument();
  });

  it("gives every column of numbers its unit", async () => {
    renderDesk();
    await screen.findByText("Hit");
    const heads = within(screen.getByRole("table", { name: RE_DAILY }))
      .getAllByRole("columnheader")
      .map((head) => head.textContent?.trim());
    expect(heads).toEqual([
      "Day",
      "Max °C (forecast / observed)",
      "Max error (°C)",
      "Min °C, 7 AM to 7 AM (forecast / observed)",
      "Min error (°C)",
      "Tonight min °C (forecast / observed)",
      "Highest wind kt (forecast / observed)",
      "Rain (forecast, observed)",
      "Rain result",
    ]);
    expect(screen.getByText("Days scored for rain")).toBeInTheDocument();
  });

  it("says how many days wait for the nightly job", async () => {
    body = { ...report, days: [], waiting_days: 12 };
    renderDesk();
    expect(await screen.findByText(RE_WAITING)).toBeInTheDocument();
    expect(screen.queryByText(RE_NO_MATCH)).not.toBeInTheDocument();
  });

  it("asks for the chosen window", async () => {
    renderDesk();
    await screen.findByText("Hit");
    fireEvent.change(screen.getByLabelText(RE_WINDOW), {
      target: { value: "7" },
    });
    await screen.findByText("Hit");
    expect(lastDays).toBe("7");
  });

  it("explains a refused read", async () => {
    status = 403;
    renderDesk();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "cannot view forecast verification"
    );
  });

  it("does not blame permissions for other failures", async () => {
    status = 500;
    renderDesk();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again later"
    );
  });

  it("reads the scores of the GAA, also for a person who belongs to several", async () => {
    const club = { ...ORG.organisation, id: "club", name: "A", slug: "a" };
    orgs = [{ ...ORG, organisation: club }, ORG];
    renderDesk();
    await screen.findByText("Hit");
    expect(lastOrg).toBe("org1");
  });

  it("says so when the user has no organisation", async () => {
    orgs = [];
    renderDesk();
    expect(await screen.findByRole("alert")).toHaveTextContent("not a member");
  });
});
