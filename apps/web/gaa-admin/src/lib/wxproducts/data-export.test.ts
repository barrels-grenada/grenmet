import { describe, expect, it } from "vitest";
import {
  exportErrorMessage,
  exportFilename,
  exportRange,
  exportUrl,
} from "./data-export";

describe("exportRange", () => {
  it("makes an inclusive first day and an exclusive end", () => {
    expect(exportRange("2026-12-01", "2026-12-03")).toEqual({
      ok: true,
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-04T00:00:00.000Z",
    });
  });

  it("accepts exactly 366 days and refuses 367", () => {
    expect(exportRange("2024-01-01", "2024-12-31").ok).toBe(true);
    expect(exportRange("2024-01-01", "2025-01-01").ok).toBe(false);
  });

  it("refuses a day that does not exist", () => {
    expect(exportRange("2026-02-31", "2026-03-02").ok).toBe(false);
    expect(exportRange("2026-03-01", "2026-04-31").ok).toBe(false);
    expect(exportRange("2024-02-29", "2024-03-01").ok).toBe(true);
  });

  it("refuses a missing or reversed range", () => {
    expect(exportRange("", "2026-12-03").ok).toBe(false);
    expect(exportRange("2026-12-04", "2026-12-03").ok).toBe(false);
  });
});

describe("exportUrl", () => {
  it("carries only dates and a format", () => {
    const url = exportUrl(
      "products",
      { start: "2026-12-01T00:00:00.000Z", end: "2026-12-02T00:00:00.000Z" },
      "json"
    );
    expect(url).toBe(
      "/api/v1/wxproducts/export?start=2026-12-01T00%3A00%3A00.000Z&end=2026-12-02T00%3A00%3A00.000Z&format=json"
    );
    expect(
      exportUrl("register", { start: "a", end: "b" }, "csv").startsWith(
        "/api/v1/eregister/export?"
      )
    ).toBe(true);
  });
});

it("names files by kind, dates and format", () => {
  expect(exportFilename("register", "2026-12-01", "2026-12-03", "csv")).toBe(
    "wx-register-2026-12-01-to-2026-12-03.csv"
  );
});

it("gives a distinct message per refusal", () => {
  const messages = new Set(
    [401, 403, 413, 422, 429, 500].map((s) => exportErrorMessage(s))
  );
  expect(messages.size).toBe(6);
});
