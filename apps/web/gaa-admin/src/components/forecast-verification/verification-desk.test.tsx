import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { VerificationDesk } from "./verification-desk";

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
      reference: null,
    },
  ],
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
    min_mae_c: null,
    min_scored_days: 0,
    misses: 0,
    rain_scored_days: 1,
    reference: null,
  },
};

let orgs: unknown[] = [ORG];
let status = 200;
let lastDays: string | null = null;
let lastOrg: string | null = null;

const server = setupServer(
  http.get(`${BASE}/api/v1/organisations/mine`, () => HttpResponse.json(orgs)),
  http.get(`${BASE}/api/v1/forecast-verification/org/mbia`, ({ request }) => {
    lastDays = new URL(request.url).searchParams.get("days");
    lastOrg = request.headers.get("x-barrels-organisation");
    return status === 200
      ? HttpResponse.json(report)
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
    expect(lastOrg).toBe("org1");
    expect(lastDays).toBe("30");
  });

  it("gives every column of numbers its unit", async () => {
    renderDesk();
    await screen.findByText("Hit");
    const heads = screen
      .getAllByRole("columnheader")
      .map((head) => head.textContent?.trim());
    expect(heads).toEqual([
      "Day",
      "Max °C (forecast / observed)",
      "Max error (°C)",
      "Min °C (forecast / observed)",
      "Min error (°C)",
      "Rain (forecast, observed)",
      "Rain result",
    ]);
    expect(screen.getByText("Days scored for rain")).toBeInTheDocument();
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
