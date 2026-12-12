/**
 * Helpers for the GMS weather data export buttons (#2906, slice 4).
 *
 * The export routes are `GET /api/v1/wxproducts/export` and
 * `GET /api/v1/eregister/export`. The browser calls them through this app's
 * same-origin API proxy, so the session token never reaches client code and the
 * query string carries only dates, a format and an optional station.
 */

import type {
  EregisterExportRegisterObservationsQuery,
  ExportFormat as ExportFormatModel,
  WxproductsExportProductsQuery,
} from "@barrelsgd/api-client";

export type ExportKind = "products" | "register";
export type ExportFormat = ExportFormatModel;

/** Permission keys from the API (`src/auth/permissions.py`); the server enforces them. */
export const EXPORT_PERMISSION: Record<ExportKind, string> = {
  products: "wxproducts.products.export",
  register: "eregister.observations.export",
};

export const EXPORT_PATH: Record<ExportKind, string> = {
  products: "/api/v1/wxproducts/export",
  register: "/api/v1/eregister/export",
};

/** The API refuses longer ranges with 422. */
export const MAX_EXPORT_DAYS = 366;

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function parseDay(value: string): number | null {
  if (!DATE.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time)) return null;
  // Date.parse rolls 2026-02-31 into March; only a round trip proves a real day.
  return new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

/**
 * Turn two calendar dates (both inclusive, UTC days) into the API's `start`
 * (inclusive) and `end` (exclusive) instants, or say what is wrong.
 */
export function exportRange(
  from: string,
  to: string
): { ok: true; start: string; end: string } | { ok: false; message: string } {
  const first = parseDay(from);
  const last = parseDay(to);
  if (first === null || last === null) {
    return { ok: false, message: "Choose a first and a last date." };
  }
  if (last < first) {
    return { ok: false, message: "The last date is before the first date." };
  }
  if ((last - first) / DAY_MS + 1 > MAX_EXPORT_DAYS) {
    return {
      ok: false,
      message: `Choose at most ${MAX_EXPORT_DAYS} days at a time.`,
    };
  }
  return {
    ok: true,
    start: new Date(first).toISOString(),
    end: new Date(last + DAY_MS).toISOString(),
  };
}

export function exportUrl(
  kind: ExportKind,
  range: { start: string; end: string },
  format: ExportFormat
): string {
  const params: Pick<
    WxproductsExportProductsQuery & EregisterExportRegisterObservationsQuery,
    "start" | "end" | "format"
  > = { start: range.start, end: range.end, format };
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)])
  );
  return `${EXPORT_PATH[kind]}?${query.toString()}`;
}

export function exportFilename(
  kind: ExportKind,
  from: string,
  to: string,
  format: ExportFormat
): string {
  const name = kind === "products" ? "weather-products" : "wx-register";
  return `${name}-${from}-to-${to}.${format}`;
}

/** What to tell the user for each refusal the export routes document. */
export function exportErrorMessage(status: number): string {
  switch (status) {
    case 401:
      return "Your session has ended. Sign in again, then retry.";
    case 403:
      return "You do not have permission to export this data.";
    case 413:
      return "That range has too many rows to export in one file. Choose a shorter range.";
    case 422:
      return `The range was refused. Choose valid dates, at most ${MAX_EXPORT_DAYS} days.`;
    case 429:
      return "Too many exports just now. Wait a minute, then retry.";
    default:
      return "The export could not be made. Try again, and tell IT if it keeps failing.";
  }
}
