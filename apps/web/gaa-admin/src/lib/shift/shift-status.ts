import type {
  MissingHour,
  ShiftDuty,
  ShiftReportsPage,
  TafIssueTime,
  TafPublic,
} from "@barrelsgd/api-client";
import type { ProductKind } from "@barrelsgd/gms/products";
import { productTitle } from "@barrelsgd/gms/products";
import { GRENADA_OFFSET } from "./clock";
import type { Duty, ProductDuty, ShiftKey, TafDuty } from "./duties";
import {
  DEFAULT_GRACE_MINUTES,
  dutiesFor,
  SHIFTS,
  TAFS_ARE_ISSUED_HERE,
} from "./duties";
import type { Sending } from "./sent-reports";
import { sendingOf, specisBetween, zulu } from "./sent-reports";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)/u;
/** An outlook belongs to the issue time that it is at most this much before. */
const OUTLOOK_EARLY = 2 * HOUR;
/** A METAR goes out from a quarter of an hour before its time. */
const METAR_EARLY = 15 * MINUTE;
const OUTLOOK_SPACING = 6 * HOUR;

/** What a source answered, or the sentence to show when it could not be read. */
export type Reading<T> = { data: T; ok: true } | { message: string; ok: false };

export interface ShiftHours {
  end: string;
  start: string;
}

export interface CatalogueShift {
  code: string;
  end_time?: string | null;
  is_active: boolean;
  start_time?: string | null;
}

export interface ShiftWindow {
  end: Date;
  key: ShiftKey;
  /** When the shift before ends. What follows the clock is that shift's until then. */
  owesFrom: Date;
  start: Date;
  title: string;
}

export interface ProductRecord {
  /** Grenada time as stored, "YYYY-MM-DDTHH:MM"; empty on an undated draft. */
  issuedAt: string;
  kind: ProductKind;
  publishedIssuedAt?: string | null;
  publishedRevision: number | null;
  revision: number;
}

export type TafRecord = Pick<
  TafPublic,
  "aerodrome" | "message_type" | "status" | "valid_from"
>;

export interface ShiftRecords {
  observations: Reading<
    Pick<MissingHour, "hour" | "observation_state" | "status">[]
  >;
  products: Reading<ProductRecord[]>;
  /** Which METARs, SPECIs and TAFs left the office. */
  reports: Reading<ShiftReportsPage>;
  /** The forecasts the shifts owe, as saved; null: the usual ones. */
  shiftDuties?: readonly ShiftDuty[] | null;
  /** When the office sends its routine TAFs. */
  tafIssueTime: TafIssueTime;
  tafs: Reading<TafRecord[]>;
}

/**
 * - `check`: published, but saved again since. The list does not say whether the
 *   published one is of this date, so a person has to look.
 * - `elsewhere`: issued outside this system, so nothing here can tell.
 * - `unknown`: the records could not be read. Never shown as late.
 */
export type DutyState =
  | "check"
  | "draft"
  | "elsewhere"
  | "issued"
  | "late"
  | "not-started"
  | "unknown";

export interface DutyStatus {
  at: Date;
  /** What a sent report still leaves to say. */
  doubt?: Sending["doubt"];
  /** True when a draft is saved, also when the duty is late. */
  draftSaved: boolean;
  /** The last moment it is in time, where that is later than `at`. */
  dueBy?: Date;
  /** The start of what it is for: the validity of a TAF, the hour of a report. */
  forAt: Date;
  /** Known from outside or by the word of staff, not from a desk here. */
  fromReports: boolean;
  href: string;
  id: string;
  /** More about the state, such as how far an observation got. */
  note?: string;
  state: DutyState;
  title: string;
  /** `report`: that the METAR or SPECI was sent, not that it was observed. */
  type: Duty["type"] | "report";
}

/** The Grenada calendar day of a moment, "YYYY-MM-DD". */
export function grenadaDay(at: Date): string {
  return new Date(at.getTime() - GRENADA_OFFSET).toISOString().slice(0, 10);
}

function moment(day: string, clock: string): Date {
  return new Date(
    Date.parse(`${day}T${clock.slice(0, 5)}:00Z`) + GRENADA_OFFSET
  );
}

/** The first time the clock shows `clock` at or after `start`. */
function firstAfter(start: Date, clock: string): Date {
  const at = moment(grenadaDay(start), clock);
  return at < start ? new Date(at.getTime() + DAY) : at;
}

/** Said where the shift hours are needed and the roster does not have them. */
export const NO_SHIFT_HOURS =
  "The shift hours are not in the roster's shift list. An administrator can fill them in under HR Setup.";

/**
 * The hours of each shift from the roster's shift list; null when one is missing
 * there, inactive or without times.
 */
export function shiftHours(
  catalogue: readonly CatalogueShift[]
): Record<ShiftKey, ShiftHours> | null {
  const hours: Partial<Record<ShiftKey, ShiftHours>> = {};
  for (const { code, key } of SHIFTS) {
    const found = catalogue.find((row) => row.code === code && row.is_active);
    const start = CLOCK.exec(found?.start_time ?? "")?.[0];
    const end = CLOCK.exec(found?.end_time ?? "")?.[0];
    if (start && end && start !== end) hours[key] = { end, start };
  }
  const { evening, morning, night } = hours;
  return evening && morning && night ? { evening, morning, night } : null;
}

/**
 * The shifts at work now, the one that began last first (two while they
 * overlap), and the one before them, whose open duties still need somebody.
 */
export function shiftsAround(
  now: Date,
  hours: Record<ShiftKey, ShiftHours>
): { current: ShiftWindow[]; previous: ShiftWindow | null } {
  const windows = SHIFTS.flatMap(({ key, title }) =>
    [-2, -1, 0].map((offset) => {
      const day = grenadaDay(new Date(now.getTime() + offset * DAY));
      const start = moment(day, hours[key].start);
      return { end: firstAfter(start, hours[key].end), key, start, title };
    })
  )
    .filter((shift) => shift.start <= now)
    .sort((a, b) => b.start.getTime() - a.start.getTime())
    .map(
      (shift, index, all): ShiftWindow => ({
        ...shift,
        owesFrom: all[index + 1]?.end ?? shift.start,
      })
    );
  return {
    current: windows.filter((shift) => now < shift.end),
    previous: windows.find((shift) => shift.end <= now) ?? null,
  };
}

/** Whether something with this season, none being all year, is owed that day. */
export function inSeason(season: ProductDuty["season"], at: Date): boolean {
  if (!season) return true;
  const day = grenadaDay(at).slice(5);
  const { from, to } = season;
  // A season can run over the new year.
  return from <= to ? from <= day && day <= to : from <= day || day <= to;
}

/** Whether a clock time falls in a shift, its last minute included. */
export function inShift(clock: string, { end, start }: ShiftHours): boolean {
  return start < end
    ? start <= clock && clock <= end
    : start <= clock || clock <= end;
}

/**
 * When a duty falls in its shift. A time outside it, after the roster moved the
 * shift, counts on the side it is nearest to, so that it is not lost a day later.
 */
function dueIn(shift: ShiftWindow, clock: string): Date {
  const after = firstAfter(shift.start, clock);
  const before = new Date(after.getTime() - DAY);
  const late = after.getTime() - shift.end.getTime();
  return late > shift.start.getTime() - before.getTime() ? before : after;
}

/** The duties of one shift with the moment each is due, soonest first. */
export function dutiesOf(
  shift: ShiftWindow,
  duties: readonly Duty[] = dutiesFor("undecided")
): { at: Date; duty: Duty }[] {
  return duties
    .flatMap((duty): { at: Date; duty: Duty }[] => {
      if (duty.type === "product") {
        return duty.shift === shift.key
          ? [{ at: dueIn(shift, duty.time), duty }]
          : [];
      }
      // Due at the very end of a shift, it is still that shift's.
      const after = new Date(shift.owesFrom.getTime() + MINUTE);
      const at = firstAfter(after, duty.time);
      return at <= shift.end ? [{ at, duty }] : [];
    })
    .filter(({ at, duty }) =>
      inSeason(duty.type === "product" ? duty.season : undefined, at)
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

interface Found {
  doubt?: Sending["doubt"];
  draftSaved?: boolean;
  fromReports?: boolean;
  note?: string;
  state: DutyState;
}

const NOTHING: Found = { state: "not-started" };
const DRAFT: Found = { draftSaved: true, state: "draft" };

function isFor(issuedAt: string, duty: ProductDuty, at: Date): boolean {
  // Four outlooks go out on one day, so the hour says which one it is.
  if (duty.kind === "outlook") {
    const issued = CLOCK.test(issuedAt.slice(11))
      ? moment(issuedAt.slice(0, 10), issuedAt.slice(11))
      : null;
    if (!issued) return false;
    const early = at.getTime() - issued.getTime();
    return early <= OUTLOOK_EARLY && early > OUTLOOK_EARLY - OUTLOOK_SPACING;
  }
  return issuedAt.slice(0, 10) === grenadaDay(at);
}

function findProduct(
  duty: ProductDuty,
  at: Date,
  records: readonly ProductRecord[]
): Found {
  let found = NOTHING;
  for (const record of records) {
    if (record.kind !== duty.kind) continue;
    const draft = isFor(record.issuedAt, duty, at);
    // Older replies only have one issue date.
    const publishedAt =
      record.publishedIssuedAt === undefined ||
      record.publishedRevision === record.revision
        ? record.issuedAt
        : record.publishedIssuedAt;
    if (
      record.publishedRevision !== null &&
      publishedAt &&
      isFor(publishedAt, duty, at)
    ) {
      if (!draft || record.publishedRevision === record.revision) {
        return { state: "issued" };
      }
      found = { note: "Published, then saved again", state: "check" };
    } else if (
      draft &&
      record.publishedRevision !== record.revision &&
      found === NOTHING
    ) {
      found = DRAFT;
    }
  }
  return found;
}

/** When the validity of a TAF starts, and by when it should be out. */
function tafTimes(duty: TafDuty, at: Date): { due: Date; from: Date } {
  const from = new Date(at.getTime() + duty.leadHours * HOUR);
  return { due: new Date(from.getTime() - duty.dueHours * HOUR), from };
}

function findTaf(from: Date, records: readonly TafRecord[]): Found {
  const states = new Set(
    records
      .filter(
        (taf) =>
          taf.message_type === "TAF" &&
          Date.parse(taf.valid_from) === from.getTime()
      )
      .map((taf) => taf.status)
  );
  if (states.has("issued") || states.has("superseded")) {
    return { state: "issued" };
  }
  if (states.has("cancelled")) return { note: "Cancelled", state: "issued" };
  if (states.has("checked")) return { ...DRAFT, note: "Checked" };
  return states.has("draft") ? DRAFT : NOTHING;
}

/** `null` when the station does not report at that hour. */
function findObservation(
  at: Date,
  records: Extract<ShiftRecords["observations"], { ok: true }>["data"]
): Found | null {
  const hour = records.find((row) => Date.parse(row.hour) === at.getTime());
  if (!hour) return null;
  switch (hour.status) {
    case "sent":
      return { note: "Sent", state: "issued" };
    case "late":
      return { note: "Sent late", state: "issued" };
    case "recorded":
      return hour.observation_state === "accepted"
        ? { note: "Approved, not sent", state: "issued" }
        : DRAFT;
    case "missing":
      return { state: "late" };
    default:
      return NOTHING;
  }
}

function find(
  duty: Duty,
  at: Date,
  records: ShiftRecords,
  tafsIssuedHere: boolean,
  now: Date
): Found | null {
  if (duty.type === "observation") {
    return records.observations.ok
      ? findObservation(at, records.observations.data)
      : { state: "unknown" };
  }
  if (duty.type === "product") {
    return records.products.ok
      ? findProduct(duty, at, records.products.data)
      : { state: "unknown" };
  }
  const { due, from } = tafTimes(duty, at);
  const found = records.tafs.ok ? findTaf(from, records.tafs.data) : null;
  if (tafsIssuedHere) return found ?? { state: "unknown" };
  return findSentTaf(from, due, records.reports, found, now);
}

/** A TAF of the other system. One in the desk here is practice: said, never counted. */
function findSentTaf(
  from: Date,
  due: Date,
  reports: ShiftRecords["reports"],
  desk: Found | null,
  now: Date
): Found {
  const note =
    desk && desk.state !== "not-started"
      ? "Only a practice TAF is on the desk here"
      : undefined;
  if (!reports.ok) return { note, state: "elsewhere" };
  const sent = sendingOf("TAF", from, due, reports.data, now);
  if (sent.state === "unknown") return { note, state: "elsewhere" };
  if (sent.state === "not-started") return { note, state: "not-started" };
  return { ...sent, fromReports: true };
}

function describe(duty: Duty, at: Date): { href: string; title: string } {
  if (duty.type === "observation") {
    return { href: "/wxproducts/hourly", title: "Observation" };
  }
  if (duty.type === "taf") {
    const { from } = tafTimes(duty, at);
    return {
      href: "/wxproducts/taf",
      title: `TAF from ${from.toISOString().slice(11, 13)}Z`,
    };
  }
  return {
    href:
      duty.kind === "outlook"
        ? "/wxproducts/alerts?kind=outlook"
        : "/wxproducts/fcsts",
    title: productTitle(duty.kind),
  };
}

/** Where every duty of a shift stands, from the records and the clock. */
export function shiftStatus(
  shift: ShiftWindow,
  records: ShiftRecords,
  now: Date,
  {
    duties = dutiesFor(records.tafIssueTime, records.shiftDuties),
    tafsIssuedHere = TAFS_ARE_ISSUED_HERE,
  }: { duties?: readonly Duty[]; tafsIssuedHere?: boolean } = {}
): DutyStatus[] {
  const owed = dutiesOf(shift, duties);
  const statuses = owed.flatMap(({ at, duty }): DutyStatus[] => {
    const found = find(duty, at, records, tafsIssuedHere, now);
    if (!found) return [];
    const taf = duty.type === "taf" ? tafTimes(duty, at) : null;
    const due = taf?.due ?? at;
    const lateFrom =
      due.getTime() + (duty.graceMinutes ?? DEFAULT_GRACE_MINUTES) * MINUTE;
    // Whether a TAF of another system is late was settled with its own time.
    const settled = duty.type === "taf" && !tafsIssuedHere;
    const open =
      !settled && (found.state === "not-started" || found.state === "draft");
    // The API already gives the hours of the register their own grace.
    const late =
      open &&
      now.getTime() >= lateFrom &&
      (duty.type !== "observation" || found.state === "draft");
    return [
      {
        ...describe(duty, at),
        at,
        doubt: found.doubt,
        draftSaved: found.draftSaved ?? false,
        dueBy: due > at ? due : undefined,
        forAt: taf?.from ?? at,
        fromReports: found.fromReports ?? false,
        id: `${duty.type}-${duty.type === "product" ? duty.kind : ""}-${at.toISOString()}`,
        note: found.note,
        state: late ? "late" : found.state,
        type: duty.type,
      },
    ];
  });
  return [...statuses, ...reportsOf(shift, owed, records.reports, now)];
}

/** The METARs of the shift that are due or nearly, and its SPECIs: were they sent? */
function reportsOf(
  shift: ShiftWindow,
  owed: readonly { at: Date; duty: Duty }[],
  reports: ShiftRecords["reports"],
  now: Date
): DutyStatus[] {
  if (!reports.ok) return [];
  const row = (kind: "METAR" | "SPECI", at: Date): DutyStatus => ({
    ...sendingOf(kind, at, at, reports.data, now),
    at,
    draftSaved: false,
    forAt: at,
    fromReports: true,
    href: "/wxproducts/hourly",
    id: `report-${kind}-${at.toISOString()}`,
    title: `${kind} ${zulu(at)}`,
    type: "report",
  });
  return [
    ...owed
      .filter(
        ({ at, duty }) =>
          duty.type === "observation" &&
          at.getTime() - METAR_EARLY <= now.getTime()
      )
      .map(({ at }) => row("METAR", at)),
    ...specisBetween(reports.data, shift.owesFrom, shift.end).map((at) =>
      row("SPECI", at)
    ),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

const STILL_OPEN = new Set<DutyState>([
  "check",
  "draft",
  "late",
  "not-started",
]);

/** What a shift left undone. What cannot be told is not called open. */
export function stillOpen(duties: readonly DutyStatus[]): DutyStatus[] {
  return duties.filter((duty) => STILL_OPEN.has(duty.state));
}

/** The days to read so that every duty of these shifts is covered. */
export function daysToRead(shifts: readonly ShiftWindow[]): {
  grenada: string[];
  utc: string[];
} {
  const due = shifts.flatMap((shift) => dutiesOf(shift).map(({ at }) => at));
  // A forecast the office saved can be due at the very start or end of a shift.
  const edges = shifts.flatMap(({ end, start }) => [start, end]);
  return {
    grenada: [...new Set([...due, ...edges].map(grenadaDay))].sort(),
    utc: [...new Set(due.map((at) => at.toISOString().slice(0, 10)))].sort(),
  };
}
