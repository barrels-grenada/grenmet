import "server-only";

import {
  aviationmetListTafs,
  hrListShiftCatalog,
  organisationsListMine,
  wxproductsLoadProducts,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { loadMissingHours } from "@/lib/missing-hours/missing-hours";
import { reportError } from "@/lib/report-error";
import type {
  CatalogueShift,
  ProductRecord,
  Reading,
  ShiftRecords,
  TafRecord,
} from "@/lib/shift/shift-status";
import { startOrganisation } from "@/lib/start-organisation";
import { isDenied, signedInClient } from "./home-loaders";
import { AERODROME } from "./next-issues";

/** The most rows that the API gives at once. */
const PRODUCT_LIMIT = 100;
/** More than ten days of routine TAFs. */
const TAF_LIMIT = 50;

interface Answer<T> {
  data?: T;
  response?: { status: number };
}

/** One source of the panel; a refusal is a normal answer and is not reported. */
async function read<T, R>(
  what: string,
  ask: () => Promise<Answer<T>>,
  pick: (data: T) => R
): Promise<Reading<R>> {
  try {
    const result = await ask();
    if (isDenied(result.response)) {
      return { message: `Your account cannot read ${what}.`, ok: false };
    }
    if (!result.data) throw new Error(`Could not read ${what}`);
    return { data: pick(result.data), ok: true };
  } catch (error) {
    reportError(error, "dashboard");
    return { message: `We could not read ${what}.`, ok: false };
  }
}

/** The answers of several days as one; a day that failed fails the whole. */
function together<T>(readings: Reading<T[]>[]): Reading<T[]> {
  const data: T[] = [];
  for (const reading of readings) {
    if (!reading.ok) return reading;
    data.push(...reading.data);
  }
  return { data, ok: true };
}

export const loadShiftCatalogue = cache(
  (): Promise<Reading<CatalogueShift[]>> =>
    read(
      "the roster's shift list",
      async () =>
        hrListShiftCatalog({
          client: await signedInClient(),
          throwOnError: false,
        }),
      (list) => list.data
    )
);

function loadProducts(day: string): Promise<Reading<ProductRecord[]>> {
  return read(
    "the forecasts",
    async () =>
      wxproductsLoadProducts({
        client: await signedInClient(),
        query: { issue_date: day, limit: PRODUCT_LIMIT },
        throwOnError: false,
      }),
    ({ products }) => {
      // A full page may leave out the one that was issued, which would then
      // read as late.
      if (products.length >= PRODUCT_LIMIT) {
        throw new Error("More products on one day than one page holds");
      }
      return products.map((product) => ({
        issuedAt: product.values.issuedAt ?? "",
        kind: product.kind,
        publishedRevision: product.publishedRevision,
        revision: product.revision,
      }));
    }
  );
}

async function loadTafs(): Promise<Reading<TafRecord[]>> {
  const mine = await read(
    "your organisations",
    async () =>
      organisationsListMine({
        client: await signedInClient(),
        throwOnError: false,
      }),
    (memberships) =>
      startOrganisation(memberships.filter((m) => m.status === "active"))
  );
  if (!mine.ok) return mine;
  const organisationId = mine.data;
  if (!organisationId) {
    return { message: "Your account cannot read the TAFs.", ok: false };
  }
  return await read(
    "the TAFs",
    async () =>
      aviationmetListTafs({
        client: await signedInClient(),
        headers: { "X-Barrels-Organisation": organisationId },
        query: { aerodrome: AERODROME, message_type: "TAF", size: TAF_LIMIT },
        throwOnError: false,
      }),
    (page) => page.data
  );
}

async function loadObservations(
  day: string
): Promise<ShiftRecords["observations"]> {
  const hours = await loadMissingHours(day);
  return hours.ok ? { data: hours.data.hours, ok: true } : hours;
}

/** Everything the shift panel compares with the duties; each source on its own. */
export async function loadShiftRecords(days: {
  grenada: string[];
  utc: string[];
}): Promise<ShiftRecords> {
  const [products, tafs, observations] = await Promise.all([
    Promise.all(days.grenada.map(loadProducts)),
    loadTafs(),
    Promise.all(days.utc.map(loadObservations)),
  ]);
  return {
    observations: together(observations),
    products: together(products),
    tafs,
  };
}
