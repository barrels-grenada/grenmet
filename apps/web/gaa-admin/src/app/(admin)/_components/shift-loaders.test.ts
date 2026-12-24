import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hours: vi.fn(),
  mine: vi.fn(),
  products: vi.fn(),
  report: vi.fn(),
  shifts: vi.fn(),
  tafs: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", () => ({
  aviationmetListTafs: mocks.tafs,
  hrListShiftCatalog: mocks.shifts,
  organisationsListMine: mocks.mine,
  wxproductsLoadProducts: mocks.products,
}));
vi.mock("./home-loaders", () => ({
  isDenied: (response?: { status: number }) =>
    response?.status === 401 || response?.status === 403,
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

import { loadShiftRecords } from "./shift-loaders";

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
  mocks.products.mockResolvedValue(ok({ products: [] }));
  mocks.hours.mockResolvedValue({ data: { hours: [] }, ok: true });
  mocks.mine.mockResolvedValue(
    ok([
      { organisation: { id: "old", slug: "gaa" }, status: "suspended" },
      { organisation: { id: "org", slug: "gaa" }, status: "active" },
    ])
  );
  mocks.tafs.mockResolvedValue(ok({ data: [] }));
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
