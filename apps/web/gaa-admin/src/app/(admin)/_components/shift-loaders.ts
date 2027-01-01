import "server-only";

import type {
  HandoverPage,
  HandoverPublic,
  ShiftDuty,
  ShiftRecords as ShiftSummary,
  TafIssueTime,
  WarningPublic,
} from "@barrelsgd/api-client";
import {
  aviationmetGetMyAccess,
  aviationmetGetSettings,
  aviationmetGetShiftRecords,
  aviationmetListHandovers,
  aviationmetListSentReports,
  aviationmetListTafs,
  aviationmetListWarnings,
  hrListShiftCatalog,
  organisationsListMine,
  wxproductsLoadProducts,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { SETTINGS_KEY } from "@/lib/aviationmet/taf";
import { loadMissingHours } from "@/lib/missing-hours/missing-hours";
import { reportError } from "@/lib/report-error";
import { HANDOVERS_ON_A_PAGE } from "@/lib/shift/handover";
import type {
  CatalogueShift,
  ProductRecord,
  Reading,
  ShiftRecords,
  TafRecord,
} from "@/lib/shift/shift-status";
import { startOrganisation } from "@/lib/start-organisation";
import { isDenied, loadLatestMetar, signedInClient } from "./home-loaders";
import { pickLatestMetar } from "./latest-metar";
import { AERODROME } from "./next-issues";

/** The most rows that the API gives at once. */
const PRODUCT_LIMIT = 100;
/** More than ten days of routine TAFs. */
const TAF_LIMIT = 50;
/** Issued warnings end within a day, so this is every one of them. */
const WARNING_LIMIT = 100;

type AerodromeWarning = Pick<WarningPublic, "text" | "valid_from" | "valid_to">;

interface Answer<T> {
  data?: T;
  response?: { status: number };
}

/** One source of the panel; a refusal is a normal answer and is not reported. */
async function read<T, R>(
  what: string,
  ask: () => Promise<Answer<T>>,
  pick: (data: T) => R,
  { retryOnFailure = false } = {}
): Promise<Reading<R> & { retryable?: boolean }> {
  try {
    const result = await ask();
    if (isDenied(result.response)) {
      return { message: `Your account cannot read ${what}.`, ok: false };
    }
    if (!result.data) throw new Error(`Could not read ${what}`);
    return { data: pick(result.data), ok: true };
  } catch (error) {
    reportError(error, "dashboard");
    const failed = {
      message: `We could not read ${what}.`,
      ok: false,
    } as const;
    return retryOnFailure ? { ...failed, retryable: true } : failed;
  }
}

const ok = <T>(data: T): Reading<T> => ({ data, ok: true });

/** The answers of several days as one; a day that failed fails the whole. */
function together<T>(readings: Reading<T[]>[]): Reading<T[]> {
  const data: T[] = [];
  for (const reading of readings) {
    if (!reading.ok) return reading;
    data.push(...reading.data);
  }
  return { data, ok: true };
}

const readShiftCatalogue = cache(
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
        query: {
          include_published_issue_date: true,
          issue_date: day,
          limit: PRODUCT_LIMIT,
        },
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
        publishedIssuedAt: product.publishedIssuedAt,
        publishedRevision: product.publishedRevision,
        revision: product.revision,
      }));
    }
  );
}

/** The organisation whose Met records the page reads; null without one. */
export const loadOrganisation = cache(
  (): Promise<Reading<string | null> & { retryable?: boolean }> =>
    read(
      "your organisations",
      async () =>
        organisationsListMine({
          client: await signedInClient(),
          throwOnError: false,
        }),
      (memberships) =>
        startOrganisation(memberships.filter((m) => m.status === "active")),
      { retryOnFailure: true }
    )
);

/** `read` for the aviation met module, which answers for one organisation. */
async function readMet<T, R>(
  what: string,
  ask: (organisationId: string) => Promise<Answer<T>>,
  pick: (data: T) => R
): Promise<Reading<R>> {
  const mine = await loadOrganisation();
  if (!mine.ok) return mine;
  const organisationId = mine.data;
  if (!organisationId) {
    return { message: `Your account cannot read ${what}.`, ok: false };
  }
  return await read(what, () => ask(organisationId), pick);
}

function loadTafs(): Promise<Reading<TafRecord[]>> {
  return readMet(
    "the TAFs",
    async (organisationId) =>
      aviationmetListTafs({
        client: await signedInClient(),
        headers: { "X-Barrels-Organisation": organisationId },
        query: { aerodrome: AERODROME, message_type: "TAF", size: TAF_LIMIT },
        throwOnError: false,
      }),
    (page) => page.data
  );
}

function readAerodromeWarnings(): Promise<Reading<AerodromeWarning[]>> {
  return readMet(
    "the aerodrome warnings",
    async (organisationId) =>
      aviationmetListWarnings({
        client: await signedInClient(),
        headers: { "X-Barrels-Organisation": organisationId },
        query: { size: WARNING_LIMIT, status: "issued" },
        throwOnError: false,
      }),
    (page) => page.data
  );
}

/**
 * Where the shift's records stand, from the one answer that shift staff may read
 * without the rights to the records themselves. Each reader below falls back to the
 * records for an account without the shift role, and for a source left out here.
 */
const loadSummary = cache(async () => {
  const summary = await readMet(
    "the shift's records",
    async (organisationId) =>
      aviationmetGetShiftRecords({
        client: await signedInClient(),
        headers: { "X-Barrels-Organisation": organisationId },
        throwOnError: false,
      }),
    (found) => found
  );
  return summary.ok ? summary.data : null;
});

export interface ShiftSettings {
  /** The forecasts the shifts owe; null: the usual ones. */
  shiftDuties: ShiftDuty[] | null;
  tafIssueTime: TafIssueTime;
}

/** An API of before a setting does not send it. */
const settingsOf = (
  found: Partial<Pick<ShiftSummary, "shift_duties" | "taf_issue_time">>
): ShiftSettings => ({
  shiftDuties: found.shift_duties ?? null,
  tafIssueTime: found.taf_issue_time ?? "undecided",
});

/** The settings of the office, for shift staff and for who may read the warnings. */
export async function readShiftSettings(): Promise<Reading<ShiftSettings>> {
  const summary = await loadSummary();
  if (summary) return ok(settingsOf(summary));
  return await readMet(
    "the settings of the Met Office",
    async (organisationId) =>
      aviationmetGetSettings({
        client: await signedInClient(),
        headers: { "X-Barrels-Organisation": organisationId },
        throwOnError: false,
      }),
    settingsOf
  );
}

/** Whether the person may change the settings of the office. */
export async function mayChangeSettings(): Promise<boolean> {
  const access = await readMet(
    "what you may do",
    async (organisationId) =>
      aviationmetGetMyAccess({
        client: await signedInClient(),
        headers: { "X-Barrels-Organisation": organisationId },
        throwOnError: false,
      }),
    (found) => found.permission_keys.includes(SETTINGS_KEY)
  );
  return access.ok && access.data;
}

/** The active shifts of the roster's list. */
export async function loadShiftCatalogue(): Promise<Reading<CatalogueShift[]>> {
  const shifts = (await loadSummary())?.shifts;
  if (!shifts) return await readShiftCatalogue();
  return { data: shifts.map((row) => ({ ...row, is_active: true })), ok: true };
}

/** The newest issued aerodrome and wind-shear warnings, also those to begin. */
export async function loadAerodromeWarnings(): Promise<
  Reading<AerodromeWarning[]>
> {
  const summary = await loadSummary();
  return summary
    ? { data: summary.warnings, ok: true }
    : await readAerodromeWarnings();
}

/** The newest accepted METAR of the aerodrome; null when there is none. */
export async function loadShiftMetar(
  now: Date
): Promise<Reading<{ observedAt: string; raw: string } | null>> {
  const metar = (await loadSummary())?.metar;
  if (metar) {
    return {
      data: metar.newest
        ? { observedAt: metar.newest.observed_at, raw: metar.newest.text }
        : null,
      ok: true,
    };
  }
  const rows = await loadLatestMetar();
  return rows.ok
    ? { data: pickLatestMetar(rows.data, AERODROME, now), ok: true }
    : rows;
}

/** A page of shift handovers, newest first. */
async function listHandovers(
  organisationId: string,
  page: number,
  size: number
) {
  return await aviationmetListHandovers({
    client: await signedInClient(),
    headers: { "X-Barrels-Organisation": organisationId },
    query: { page, size },
    throwOnError: false,
  });
}

export async function loadHandovers(page = 1): Promise<
  Reading<HandoverPage> & {
    organisationId?: string | null;
    retryable?: boolean;
  }
> {
  const mine = await loadOrganisation();
  if (!mine.ok)
    return mine.retryable ? mine : { ...mine, organisationId: null };
  const organisationId = mine.data;
  const denied = {
    message: "Your account cannot read the shift handovers.",
    ok: false,
    organisationId,
  } as const;
  if (!organisationId) return denied;
  try {
    const { data, response } = await listHandovers(
      organisationId,
      page,
      HANDOVERS_ON_A_PAGE
    );
    if (isDenied(response) || response?.status === 404) return denied;
    if (data) return { data, ok: true, organisationId };
    if (response && response.status < 500) {
      return {
        message: "We could not read the shift handovers.",
        ok: false,
        organisationId,
      };
    }
    throw new Error("Could not read the shift handovers");
  } catch (error) {
    reportError(error, "dashboard");
    return {
      message: "We could not read the shift handovers.",
      ok: false,
      organisationId,
      retryable: true,
    };
  }
}

export function loadLatestHandover(): Promise<Reading<HandoverPublic | null>> {
  return readMet(
    "the last handover",
    async (organisationId) => {
      const answer = await listHandovers(organisationId, 1, 1);
      if (answer.response?.status === 403) return { data: [] };
      return { data: answer.data?.data, response: answer.response };
    },
    (found) => found[0] ?? null
  );
}

/** Which METARs, SPECIs and TAFs of the last two days left the office. */
export const loadSentReports = cache(
  (): Promise<ShiftRecords["reports"]> =>
    readMet(
      "which reports were sent",
      async (organisationId) =>
        aviationmetListSentReports({
          client: await signedInClient(),
          headers: { "X-Barrels-Organisation": organisationId },
          throwOnError: false,
        }),
      (found) => found
    )
);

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
  const summary = await loadSummary();
  const covers = (list: string[]) =>
    summary !== null &&
    list.every((day) => summary.first_day <= day && day <= summary.last_day);
  // A day outside the answer would read as "nothing done".
  const found =
    summary && covers(days.grenada) && covers(days.utc) ? summary : null;
  const [products, tafs, observations, reports, settings] = await Promise.all([
    found?.products
      ? ok(
          found.products.map((product) => ({
            issuedAt: product.issued_at,
            kind: product.kind as ProductRecord["kind"],
            publishedIssuedAt: product.published_issued_at,
            publishedRevision: product.published_revision,
            revision: product.revision,
          }))
        )
      : Promise.all(days.grenada.map(loadProducts)).then(together),
    found
      ? ok(found.tafs.filter((taf) => taf.aerodrome === AERODROME))
      : loadTafs(),
    found?.hours
      ? ok(found.hours)
      : Promise.all(days.utc.map(loadObservations)).then(together),
    loadSentReports(),
    readShiftSettings(),
  ]);
  return {
    observations,
    // The usual forecasts may not be the ones owed, so none is judged by them. The
    // TAF time counts as not chosen, which calls nobody late too soon.
    products: settings.ok ? products : settings,
    reports,
    tafs,
    ...(settings.ok ? settings.data : settingsOf({})),
  };
}
