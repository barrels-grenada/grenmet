import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handovers: vi.fn(),
  hours: vi.fn(),
  mine: vi.fn(),
  products: vi.fn(),
  report: vi.fn(),
  sent: vi.fn(),
  shifts: vi.fn(),
  settings: vi.fn(),
  summary: vi.fn(),
  tafs: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", () => ({
  aviationmetGetMyAccess: vi.fn(),
  aviationmetGetSettings: mocks.settings,
  aviationmetGetShiftRecords: mocks.summary,
  aviationmetListHandovers: mocks.handovers,
  aviationmetListSentReports: mocks.sent,
  aviationmetListWarnings: vi.fn(),
  aviationmetListTafs: mocks.tafs,
  hrListShiftCatalog: mocks.shifts,
  organisationsListMine: mocks.mine,
  wxproductsLoadProducts: mocks.products,
}));
vi.mock("./home-loaders", () => ({
  isDenied: (response?: { status: number }) =>
    response?.status === 401 || response?.status === 403,
  loadLatestMetar: async () => ({ message: "no", ok: false }),
  signedInClient: async () => ({}),
}));
vi.mock("@/lib/missing-hours/missing-hours", () => ({
  loadMissingHours: mocks.hours,
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: <T>(fn: T) => fn,
}));

import {
  loadAerodromeWarnings,
  loadHandovers,
  loadLatestHandover,
  loadShiftCatalogue,
  loadShiftMetar,
  loadShiftRecords,
} from "./shift-loaders";

const DAYS = { grenada: ["2026-12-24", "2026-12-25"], utc: ["2026-12-25"] };
const ok = (data: unknown) => ({ data, response: { status: 200 } });
const product = {
  id: "p",
  kind: "evening",
  publishedRevision: null,
  revision: 1,
  updatedAt: "2026-12-24T20:00:00Z",
  values: { issuedAt: "2026-12-24T18:00", summary: "text" },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.summary.mockResolvedValue({ error: {}, response: { status: 403 } });
  mocks.settings.mockResolvedValue(ok({}));
  mocks.products.mockResolvedValue(ok({ products: [] }));
  mocks.hours.mockResolvedValue({ data: { hours: [] }, ok: true });
  mocks.mine.mockResolvedValue(
    ok([
      { organisation: { id: "old", slug: "gaa" }, status: "suspended" },
      { organisation: { id: "org", slug: "gaa" }, status: "active" },
    ])
  );
  mocks.tafs.mockResolvedValue(ok({ data: [] }));
  mocks.sent.mockResolvedValue({ error: {}, response: { status: 403 } });
});

it("reads each day and keeps only what the panel compares", async () => {
  mocks.products.mockResolvedValueOnce(ok({ products: [product] }));
  const { products } = await loadShiftRecords(DAYS);
  expect(
    mocks.products.mock.calls.map(([options]) => options.query.issue_date)
  ).toEqual(DAYS.grenada);
  expect(products).toEqual({
    data: [
      {
        issuedAt: "2026-12-24T18:00",
        kind: "evening",
        publishedRevision: null,
        revision: 1,
      },
    ],
    ok: true,
  });
});

it("asks for the TAFs of the active organisation", async () => {
  await loadShiftRecords(DAYS);
  expect(mocks.tafs.mock.calls[0]?.[0].headers).toEqual({
    "X-Barrels-Organisation": "org",
  });
});

it("shows a refusal without reporting it, and keeps the other sources", async () => {
  mocks.products.mockResolvedValue({ error: {}, response: { status: 403 } });
  const records = await loadShiftRecords(DAYS);
  expect(records.products).toEqual({
    message: "Your account cannot read the forecasts.",
    ok: false,
  });
  expect(records.tafs.ok).toBe(true);
  expect(records.observations.ok).toBe(true);
  expect(mocks.report).not.toHaveBeenCalled();
});

it("fails the forecasts when one day failed or was cut off", async () => {
  mocks.products.mockResolvedValueOnce({
    error: {},
    response: { status: 500 },
  });
  expect((await loadShiftRecords(DAYS)).products.ok).toBe(false);
  mocks.products.mockResolvedValueOnce(
    ok({ products: Array.from({ length: 100 }, () => product) })
  );
  expect((await loadShiftRecords(DAYS)).products.ok).toBe(false);
  expect(mocks.report).toHaveBeenCalledTimes(2);
});

const SUMMARY = {
  first_day: "2026-12-22",
  hours: [
    {
      hour: "2026-12-25T01:00:00Z",
      observation_state: null,
      status: "missing",
    },
  ],
  last_day: "2026-12-25",
  metar: {
    newest: { observed_at: "2026-12-24T19:00:00Z", text: "METAR TGPY" },
  },
  products: [
    {
      issued_at: "2026-12-24T18:00",
      kind: "evening",
      published_revision: 1,
      revision: 1,
    },
  ],
  shifts: [{ code: "M", end_time: "14:00", start_time: "05:45" }],
  tafs: ["TGPY", "TGPZ"].map((aerodrome) => ({
    aerodrome,
    message_type: "TAF",
    status: "issued",
    valid_from: "2026-12-25T00:00:00Z",
  })),
  warnings: [
    {
      text: "TGPY AD WRNG 1",
      valid_from: "2026-12-24T19:00:00Z",
      valid_to: "2026-12-24T23:00:00Z",
    },
  ],
};

it("gives an account with only the shift role every reading", async () => {
  mocks.summary.mockResolvedValue(ok(SUMMARY));
  const records = await loadShiftRecords(DAYS);
  expect(records.products).toEqual({
    data: [
      {
        issuedAt: "2026-12-24T18:00",
        kind: "evening",
        publishedRevision: 1,
        revision: 1,
      },
    ],
    ok: true,
  });
  expect(records.observations).toEqual({ data: SUMMARY.hours, ok: true });
  // The TAF of another aerodrome is not the one that is due.
  expect(records.tafs).toEqual({ data: [SUMMARY.tafs[0]], ok: true });
  expect(await loadAerodromeWarnings()).toEqual({
    data: SUMMARY.warnings,
    ok: true,
  });
  expect(await loadShiftMetar(new Date())).toEqual({
    data: { observedAt: "2026-12-24T19:00:00Z", raw: "METAR TGPY" },
    ok: true,
  });
  expect(await loadShiftCatalogue()).toEqual({
    data: [{ ...SUMMARY.shifts[0], is_active: true }],
    ok: true,
  });
  for (const own of [mocks.products, mocks.hours, mocks.tafs, mocks.shifts]) {
    expect(own).not.toHaveBeenCalled();
  }
});

it("reads the records themselves for a source or a day it leaves out", async () => {
  mocks.summary.mockResolvedValue(ok({ ...SUMMARY, products: null }));
  await loadShiftRecords(DAYS);
  expect(mocks.products).toHaveBeenCalledTimes(2);
  expect(mocks.hours).not.toHaveBeenCalled();
  await loadShiftRecords({ ...DAYS, utc: ["2026-12-20"] });
  expect(mocks.hours).toHaveBeenCalledWith("2026-12-20");
});

it("judges no forecast by the usual ones while the settings cannot be read", async () => {
  mocks.settings.mockResolvedValue({ error: {}, response: { status: 500 } });
  expect(await loadShiftRecords(DAYS)).toMatchObject({
    products: {
      message: "We could not read the settings of the Met Office.",
      ok: false,
    },
    shiftDuties: null,
    tafIssueTime: "undecided",
    tafs: { ok: true },
  });
});

it("reads the settings of the office, also from an API of before them", async () => {
  const saved = async () => {
    const { shiftDuties, tafIssueTime } = await loadShiftRecords(DAYS);
    return { shiftDuties, tafIssueTime };
  };
  mocks.settings.mockResolvedValue(
    ok({ shift_duties: [], taf_issue_time: "one_hour" })
  );
  expect(await saved()).toEqual({ shiftDuties: [], tafIssueTime: "one_hour" });
  const duty = { kind: "morning", shift: "morning", time: "08:00" };
  mocks.summary.mockResolvedValue(
    ok({ ...SUMMARY, shift_duties: [duty], taf_issue_time: "two_hours" })
  );
  expect(await saved()).toEqual({
    shiftDuties: [duty],
    tafIssueTime: "two_hours",
  });
  mocks.summary.mockResolvedValue(ok(SUMMARY));
  expect(await saved()).toEqual({
    shiftDuties: null,
    tafIssueTime: "undecided",
  });
});

it("asks for one handover and keeps a failed read distinct from a refusal", async () => {
  mocks.handovers.mockResolvedValueOnce(ok({ data: [{ id: "avh_1" }] }));
  expect(await loadLatestHandover()).toEqual({
    data: { id: "avh_1" },
    ok: true,
  });
  expect(mocks.handovers).toHaveBeenCalledWith(
    expect.objectContaining({
      headers: { "X-Barrels-Organisation": "org" },
      query: { page: 1, size: 1 },
    })
  );
  mocks.handovers.mockResolvedValueOnce({ response: { status: 403 } });
  expect(await loadLatestHandover()).toEqual({ data: null, ok: true });
  mocks.handovers.mockResolvedValueOnce({ response: { status: 503 } });
  expect(await loadLatestHandover()).toEqual({
    message: "We could not read the last handover.",
    ok: false,
  });
});

const unavailable = (status: number) => ({ response: { status } });

it.each(["thrown", 500, 401, 403] as const)(
  "classifies an organisation read failure (%s) before asking for handovers",
  async (status) => {
    if (status === "thrown") {
      mocks.mine.mockRejectedValueOnce(new Error("offline"));
    } else {
      mocks.mine.mockResolvedValueOnce(unavailable(status));
    }
    const found = await loadHandovers();
    expect(found.ok).toBe(false);
    expect(found.retryable === true).toBe(
      status === "thrown" || status === 500
    );
    expect(mocks.handovers).not.toHaveBeenCalled();
  }
);

it.each(["thrown", 500, 401, 403, 404, 422] as const)(
  "classifies a handover list failure (%s) and keeps its organisation",
  async (status) => {
    if (status === "thrown") {
      mocks.handovers.mockRejectedValueOnce(new Error("offline"));
    } else {
      mocks.handovers.mockResolvedValueOnce(unavailable(status));
    }
    const found = await loadHandovers();
    expect(found).toMatchObject({ ok: false, organisationId: "org" });
    expect(found.retryable === true).toBe(
      status === "thrown" || status === 500
    );
  }
);
