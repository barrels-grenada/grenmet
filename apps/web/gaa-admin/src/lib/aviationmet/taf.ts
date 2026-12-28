import type {
  CloudLayer,
  TafChange,
  TafCreate,
  TafGroup,
  TafPublic,
} from "@barrelsgd/api-client";
import {
  aftnTextError,
  errorStatus,
  formatDesk,
  NOT_THIS_ACCOUNT,
  parseUtcInput,
} from "./warnings";

/**
 * Form rules for TAFs (#4101). They mirror `apps/api/fastapi/src/aviationmet`
 * (`schemas_taf.py`, `taf_schedule.py`); the API stays the authority and its
 * answers are shown beside the form too.
 */

const HOUR_MS = 3_600_000;
const VALIDITY_MS = 24 * HOUR_MS;
export const START_HOURS = [0, 6, 12, 18] as const;
const MAX_START_AHEAD_MS = 24 * HOUR_MS;
export const MAX_CHANGES = 12;

export const TAF_READ_KEY = "aviationmet.tafs.read";
export const TAF_WRITE_KEY = "aviationmet.tafs.write";
export const TAF_CHECK_KEY = "aviationmet.tafs.check";
export const TAF_ISSUE_KEY = "aviationmet.tafs.issue";
export const TAF_AMEND_KEY = "aviationmet.tafs.amend";
export const TAF_CANCEL_KEY = "aviationmet.tafs.cancel";
export const SETTINGS_KEY = "aviationmet.settings.manage";

export interface TafAccess {
  canAmend: boolean;
  canCancel: boolean;
  canCheck: boolean;
  canIssue: boolean;
  canManage: boolean;
  canRead: boolean;
  canWrite: boolean;
}

/**
 * What the desk shows: one key per action. It only hides buttons; the API
 * checks the key on every call. Unknown access shows nothing.
 */
export function tafAccess(keys: readonly string[] | undefined): TafAccess {
  const held = new Set((keys ?? []).map((key) => key.toLowerCase()));
  return {
    canAmend: held.has(TAF_AMEND_KEY),
    canCancel: held.has(TAF_CANCEL_KEY),
    canCheck: held.has(TAF_CHECK_KEY),
    canIssue: held.has(TAF_ISSUE_KEY),
    canManage: held.has(SETTINGS_KEY),
    canRead: held.has(TAF_READ_KEY),
    canWrite: held.has(TAF_WRITE_KEY),
  };
}

export const CHANGE_INDICATORS = [
  "BECMG",
  "TEMPO",
  "FM",
  "PROB30",
  "PROB40",
  "PROB30 TEMPO",
  "PROB40 TEMPO",
] as const;

export interface GroupValues {
  cavok: boolean;
  clouds: string;
  direction: string;
  gust: string;
  speed: string;
  visibility: string;
  weather: string;
}

export interface ChangeValues extends GroupValues {
  fromTime: string;
  indicator: string;
  toTime: string;
  /** A client-side key for the list; never sent. */
  uid?: string;
}

export interface TafFormValues {
  aerodrome: string;
  base: GroupValues;
  changes: ChangeValues[];
  validFrom: string;
  validTo: string;
}

export const EMPTY_GROUP: GroupValues = {
  cavok: false,
  clouds: "",
  direction: "",
  gust: "",
  speed: "",
  visibility: "",
  weather: "",
};

export const EMPTY_TAF_FORM: TafFormValues = {
  aerodrome: "TGPY",
  base: EMPTY_GROUP,
  changes: [],
  validFrom: "",
  validTo: "",
};

export const EMPTY_CHANGE: ChangeValues = {
  ...EMPTY_GROUP,
  fromTime: "",
  indicator: "TEMPO",
  toTime: "",
};

export type GroupErrors = Partial<
  Record<
    keyof GroupValues | "fromTime" | "toTime" | "group" | "indicator",
    string
  >
>;

export interface TafFormErrors {
  aerodrome?: string;
  base?: GroupErrors;
  changes?: GroupErrors[];
  validFrom?: string;
  validTo?: string;
}

export type TafMode = { kind: "new" } | { kind: "amend"; original: TafPublic };

const ICAO = /^[A-Z]{4}$/u;
const DIGITS = /^\d+$/u;
/** The weather groups the API accepts (`_is_weather` in aviationmet's schemas_taf.py). */
const WEATHER =
  /^(?=[-+]?[A-Z]{2,8}$)(?:NS[WC]|VCSH|(?:[-+]|VC)?(?:TS|(?:MI|BC|PR|DR|BL|SH|TS|FZ)?(?:(?:DZ|RA|SN|SG|PL|GR|GS|UP)+|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)))$/u;
const SPLIT = /[\s,]+/u;
const CLOUD = /^(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU)?$/u;
const VERTICAL_VISIBILITY = /^VV(0\d{2}|100)$/u;

/** A new TAF is valid for 24 hours from 00, 06, 12 or 18Z. Null when it is. */
export function routineWindowError(from: Date, to: Date): string | null {
  const onTheHour =
    from.getUTCMinutes() === 0 &&
    from.getUTCSeconds() === 0 &&
    from.getUTCMilliseconds() === 0;
  if (
    !(
      onTheHour &&
      (START_HOURS as readonly number[]).includes(from.getUTCHours())
    )
  ) {
    return `A TAF is valid from 00, 06, 12 or 18Z exactly (this one starts at ${hhmm(from)}Z)`;
  }
  if (to.getTime() - from.getTime() !== VALIDITY_MS) {
    return "A TAF is valid for 24 hours";
  }
  return null;
}

function hhmm(date: Date): string {
  return date.toISOString().slice(11, 16).replace(":", "");
}

export function parseClouds(text: string): {
  error?: string;
  layers?: CloudLayer[];
  /** Feet, from VV: the sky cannot be seen. */
  verticalVisibility?: number;
} {
  const words = text.split(SPLIT).filter((word) => word !== "");
  const [vertical] = words.flatMap(
    (word) => VERTICAL_VISIBILITY.exec(word.toUpperCase())?.[1] ?? []
  );
  if (vertical !== undefined) {
    return words.length > 1
      ? { error: "VV is given instead of cloud layers" }
      : { layers: [], verticalVisibility: Number(vertical) * 100 };
  }
  if (words.length > 4) return { error: "At most four cloud layers" };
  const layers: CloudLayer[] = [];
  for (const word of words) {
    const match = CLOUD.exec(word.toUpperCase());
    if (!match) {
      return {
        error: `${word} is not a cloud group; write amount, height in hundreds of feet and type, such as BKN020CB, or VV002 when the sky cannot be seen`,
      };
    }
    const height = Number(match[2]) * 100;
    layers.push({
      amount: match[1] as CloudLayer["amount"],
      cloud_type: (match[3] as CloudLayer["cloud_type"]) ?? null,
      height_ft: height,
    });
  }
  return { layers };
}

function whole(
  raw: string,
  name: string,
  max: number
): { error?: string; value?: number } {
  const text = raw.trim();
  if (text === "") return {};
  if (!DIGITS.test(text)) return { error: `${name} is a whole number` };
  const value = Number(text);
  return value > max ? { error: `${name} is at most ${max}` } : { value };
}

function parseWeather(text: string): { codes?: string[]; error?: string } {
  const codes = text
    .split(SPLIT)
    .filter((code) => code !== "")
    .map((code) => code.toUpperCase());
  if (codes.length > 3) return { error: "At most three weather groups" };
  if (!codes.every((code) => WEATHER.test(code))) {
    return { error: "Present weather is a coded group such as -TSRA or BR" };
  }
  return { codes };
}

interface GroupResult {
  errors: GroupErrors;
  group?: TafGroup;
}

function windErrors(
  speed: { error?: string; value?: number },
  gust: { error?: string; value?: number },
  direction: { error?: string; value?: number }
): GroupErrors {
  const errors: GroupErrors = {};
  if (speed.error) errors.speed = speed.error;
  if (gust.error) errors.gust = gust.error;
  if (direction.error) errors.direction = direction.error;
  else if (direction.value !== undefined && speed.value === undefined) {
    errors.speed = "A wind direction needs a wind speed";
  }
  if (
    !gust.error &&
    gust.value !== undefined &&
    speed.value !== undefined &&
    gust.value < speed.value
  ) {
    errors.gust = "A gust cannot be lighter than the mean wind";
  }
  return errors;
}

function requiredErrors(
  values: GroupValues,
  base: boolean,
  seen: {
    errors: GroupErrors;
    hasWxOrCloud: boolean;
    speed: number | undefined;
    visibility: number | undefined;
  }
): GroupErrors {
  const out: GroupErrors = {};
  if (base) {
    if (seen.speed === undefined && !seen.errors.speed) {
      out.speed = "The base forecast needs a wind speed";
    }
    if (
      !values.cavok &&
      seen.visibility === undefined &&
      !seen.errors.visibility
    ) {
      out.visibility = "The base forecast needs a visibility or CAVOK";
    }
  } else if (
    !(
      values.cavok ||
      seen.hasWxOrCloud ||
      seen.speed !== undefined ||
      seen.visibility !== undefined
    )
  ) {
    out.group = "A change group needs at least one forecast element";
  }
  return out;
}

function parseGroup(
  values: GroupValues,
  base: boolean,
  codeRules: boolean
): GroupResult {
  const speed = whole(values.speed, "Wind speed", 250);
  const gust = whole(values.gust, "Gust", 250);
  const direction = whole(values.direction, "Wind direction", 360);
  const visibility = whole(values.visibility, "Visibility", 9999);
  const weather = parseWeather(values.weather);
  const clouds = parseClouds(values.clouds);
  const errors = windErrors(speed, gust, direction);
  if (visibility.error) errors.visibility = visibility.error;
  if (weather.error) errors.weather = weather.error;
  if (clouds.error) errors.clouds = clouds.error;
  if (clouds.verticalVisibility !== undefined && !codeRules) {
    errors.clouds = "Vertical visibility needs the TAF coding rules to be on.";
  }
  const hasWxOrCloud =
    (weather.codes?.length ?? 0) > 0 ||
    (clouds.layers?.length ?? 0) > 0 ||
    clouds.verticalVisibility !== undefined;
  if (values.cavok && (visibility.value !== undefined || hasWxOrCloud)) {
    errors.cavok = "CAVOK excludes visibility, weather and cloud";
  }
  Object.assign(
    errors,
    requiredErrors(values, base, {
      errors,
      hasWxOrCloud,
      speed: speed.value,
      visibility: visibility.value,
    })
  );
  if (Object.keys(errors).length > 0) return { errors };
  return {
    errors,
    group: {
      cavok: values.cavok,
      clouds: clouds.layers ?? [],
      gust_kt: gust.value ?? null,
      ...(clouds.verticalVisibility === undefined
        ? {}
        : { vertical_visibility_ft: clouds.verticalVisibility }),
      visibility_m: visibility.value ?? null,
      weather: weather.codes ?? [],
      wind_direction_deg: direction.value ?? null,
      wind_speed_kt: speed.value ?? null,
    },
  };
}

function windowErrors(
  mode: TafMode,
  from: Date | null,
  to: Date | null,
  now: Date
): Pick<TafFormErrors, "validFrom" | "validTo"> {
  const out: Pick<TafFormErrors, "validFrom" | "validTo"> = {};
  if (!from) out.validFrom = "Give the start time in UTC";
  if (!to) out.validTo = "Give the end time in UTC";
  if (!(from && to)) return out;
  if (to <= from) {
    out.validTo = "The end must be after the start";
  } else if (mode.kind === "new") {
    const routine = routineWindowError(from, to);
    if (routine) out.validFrom = routine;
    else if (from.getTime() > now.getTime() + MAX_START_AHEAD_MS) {
      out.validFrom = "The start may be at most 24 hours ahead";
    }
  } else {
    const end = new Date(mode.original.valid_to);
    if (to.getTime() !== end.getTime()) {
      out.validTo = `An amendment keeps the validity end of the TAF it amends (${formatDesk(mode.original.valid_to)})`;
    }
    if (from < new Date(mode.original.valid_from)) {
      out.validFrom = "An amendment cannot start before the TAF it amends";
    }
  }
  return out;
}

function hourOf(time: Date): Date {
  return new Date(Math.floor(time.getTime() / HOUR_MS) * HOUR_MS);
}

/** A time that is not given has its own message. */
function isWholeHour(time: Date | null): boolean {
  return time === null || time.getTime() % HOUR_MS === 0;
}

interface ChangeTimes {
  end: Date | null;
  from: Date | null;
  /** The text of a TEMPO, BECMG or PROB gives hours only; an FM gives minutes. */
  hoursOnly: boolean;
  start: Date | null;
  to: Date | null;
}

function fromTimeError(times: ChangeTimes): string | null {
  const { end, from, hoursOnly, start, to } = times;
  if (!start) return "Give the start time in UTC";
  if (hoursOnly && !(isWholeHour(start) && isWholeHour(end))) {
    return "TEMPO, BECMG and PROB times are whole hours";
  }
  if (!(from && to)) return null;
  // A group may begin in the hour the TAF begins: an amendment begins now, not on
  // the hour.
  const earliest = hoursOnly ? hourOf(from) : from;
  if (start < earliest || start >= to || (end ?? start) > to) {
    return "A change group must lie inside the TAF's validity";
  }
  return null;
}

function toTimeError(times: ChangeTimes, given: boolean): string | null {
  const { end, hoursOnly, start } = times;
  if (!hoursOnly) return given ? "FM has a start time only" : null;
  if (end === null || (start && end <= start)) {
    return "A change group needs an end time after its start";
  }
  return null;
}

function changeErrors(
  change: ChangeValues,
  from: Date | null,
  to: Date | null,
  codeRules: boolean
): { errors: GroupErrors; parsed?: TafChange } {
  const result = parseGroup(change, false, codeRules);
  const errors = { ...result.errors };
  if (!codeRules && change.indicator.endsWith(" TEMPO")) {
    errors.indicator = "PROB TEMPO needs the TAF coding rules to be on.";
  }
  const start = parseUtcInput(change.fromTime);
  const end = change.toTime === "" ? null : parseUtcInput(change.toTime);
  const times = { end, from, hoursOnly: change.indicator !== "FM", start, to };
  const fromTime = fromTimeError(times);
  const toTime = toTimeError(times, change.toTime !== "");
  if (fromTime) errors.fromTime = fromTime;
  if (toTime) errors.toTime = toTime;
  if (Object.keys(errors).length > 0 || !(start && result.group)) {
    return { errors };
  }
  return {
    errors,
    parsed: {
      ...result.group,
      from_time: start.toISOString(),
      indicator: change.indicator as TafChange["indicator"],
      to_time: end ? end.toISOString() : null,
    },
  };
}

export function validateTafForm(
  values: TafFormValues,
  mode: TafMode,
  now: Date,
  codeRules = false
): { errors: TafFormErrors; payload?: TafCreate } {
  const errors: TafFormErrors = {};
  const aerodrome = values.aerodrome.trim().toUpperCase();
  if (!ICAO.test(aerodrome)) {
    errors.aerodrome = "The aerodrome is a four-letter ICAO indicator";
  }
  const from = parseUtcInput(values.validFrom);
  const to = parseUtcInput(values.validTo);
  Object.assign(errors, windowErrors(mode, from, to, now));

  const base = parseGroup(values.base, true, codeRules);
  if (Object.keys(base.errors).length > 0) errors.base = base.errors;

  const changes: TafChange[] = [];
  const changeProblems: GroupErrors[] = [];
  if (values.changes.length > MAX_CHANGES) {
    errors.validFrom =
      errors.validFrom ?? `At most ${MAX_CHANGES} change groups`;
  }
  for (const change of values.changes) {
    const result = changeErrors(change, from, to, codeRules);
    changeProblems.push(result.errors);
    if (result.parsed) changes.push(result.parsed);
  }
  if (changeProblems.some((item) => Object.keys(item).length > 0)) {
    errors.changes = changeProblems;
  }

  if (Object.keys(errors).length > 0 || !(from && to && base.group)) {
    return { errors };
  }
  return {
    errors,
    payload: {
      aerodrome,
      forecast: { base: base.group, changes },
      valid_from: from.toISOString(),
      valid_to: to.toISOString(),
    },
  };
}

function hundreds(feet: number): string {
  return String(feet / 100).padStart(3, "0");
}

function groupValues(group: TafGroup): GroupValues {
  return {
    cavok: group.cavok ?? false,
    clouds:
      group.vertical_visibility_ft == null
        ? (group.clouds ?? [])
            .map(
              (c) => `${c.amount}${hundreds(c.height_ft)}${c.cloud_type ?? ""}`
            )
            .join(" ")
        : `VV${hundreds(group.vertical_visibility_ft)}`,
    direction:
      group.wind_direction_deg == null
        ? ""
        : String(group.wind_direction_deg).padStart(3, "0"),
    gust: group.gust_kt == null ? "" : String(group.gust_kt),
    speed: group.wind_speed_kt == null ? "" : String(group.wind_speed_kt),
    visibility: group.visibility_m == null ? "" : String(group.visibility_m),
    weather: (group.weather ?? []).join(" "),
  };
}

/** Fill the form from a stored draft, to edit it. */
export function valuesFromTaf(taf: TafPublic): TafFormValues {
  const iso = (value: string) => new Date(value).toISOString().slice(0, 16);
  return {
    aerodrome: taf.aerodrome,
    base: taf.forecast ? groupValues(taf.forecast.base) : EMPTY_GROUP,
    changes: (taf.forecast?.changes ?? []).map((change, index) => ({
      ...groupValues(change),
      fromTime: iso(change.from_time),
      indicator: change.indicator,
      toTime: change.to_time ? iso(change.to_time) : "",
      uid: `saved-${index}`,
    })),
    validFrom: iso(taf.valid_from),
    validTo: iso(taf.valid_to),
  };
}

export interface Reason {
  allowed: boolean;
  reason?: string;
}

const STOPPED = "Correct the errors of the coding check first.";
const ENDED =
  "This TAF's validity has ended, so it can no longer be checked or issued.";

/** `secondPerson` is the organisation setting; unknown reads as on, the stricter view. */
export function checkRule(
  taf: TafPublic,
  me: string | null,
  now: Date,
  secondPerson = true
): Reason {
  if (taf.status !== "draft") return { allowed: false };
  if (new Date(taf.valid_to) <= now) return { allowed: false, reason: ENDED };
  if (taf.stopped) return { allowed: false, reason: STOPPED };
  if (me === null) return { allowed: false, reason: "Checking who you are" };
  if (secondPerson && taf.drafted_by === me) {
    return {
      allowed: false,
      reason: "You drafted this TAF, so another forecaster must check it.",
    };
  }
  return { allowed: true };
}

export function issueRule(
  taf: TafPublic,
  me: string | null,
  now: Date,
  secondPerson = true
): Reason {
  if (
    (taf.status === "draft" || taf.status === "checked") &&
    new Date(taf.valid_to) <= now
  ) {
    return { allowed: false, reason: ENDED };
  }
  if (taf.status === "draft") {
    return {
      allowed: false,
      reason: secondPerson
        ? "A second forecaster must check it first."
        : "Check it first.",
    };
  }
  if (taf.status !== "checked") return { allowed: false };
  if (taf.stopped) {
    return {
      allowed: false,
      reason:
        "The coding check found an error. The person who drafted this TAF can discard it and write it again.",
    };
  }
  if (taf.issue_from && now < new Date(taf.issue_from)) {
    return {
      allowed: false,
      reason: `This TAF can be issued from ${formatDesk(taf.issue_from)}.`,
    };
  }
  if (me === null) return { allowed: false, reason: "Checking who you are" };
  // The database still refuses an issuer who also checked until the contract
  // migration of #4115 ships, so the desk offers no self-issue even when off.
  if (taf.checked_by === me) {
    return {
      allowed: false,
      reason: secondPerson
        ? "You checked this TAF, so someone else must issue it."
        : "You checked this TAF. Self-issue is not available yet, so someone else must issue it.",
    };
  }
  return { allowed: true };
}

/** Where a TAF stands. The API says it (`taf_in_force.py`); the desk works out nothing. */
export type TafPlace = NonNullable<TafPublic["place"]>;
/** Null: not known, so no TAF is called in force and none can be amended or cancelled. */
export type TafPlaces = ReadonlyMap<string, TafPlace> | null;

/** A TAF begins or ends at a full hour, whether or not the desk was read since. */
const PLACE_HOLDS_MS = 2 * 60_000;

/** The places in a reading: `current` holds every TAF that is in force, next or cancelled. */
export function placesIn(
  current: TafPublic[],
  others: TafPublic[],
  readAt: number,
  now: Date
): TafPlaces {
  if (now.getTime() - readAt > PLACE_HOLDS_MS) return null;
  // During a release the page can be newer than the API.
  if (current.some((taf) => taf.place === undefined)) return null;
  const places = new Map<string, TafPlace>();
  // The lists are not read in one moment, so the others only say what was replaced.
  for (const { id, place } of others) {
    if (place === "replaced") places.set(id, place);
  }
  for (const { id, place } of current) {
    if (place) places.set(id, place);
  }
  return places;
}

/** A TAF or AMD that is in force or will be. Only that one can be cancelled. */
export function cancelRule(taf: TafPublic, places: TafPlaces): boolean {
  const place = places?.get(taf.id);
  return taf.status === "issued" && (place === "in_force" || place === "next");
}

/**
 * It can be amended too. So can a cancelled TAF while its cancellation counts, or the
 * aerodrome would have none until the next routine TAF.
 */
export function amendRule(taf: TafPublic, places: TafPlaces): boolean {
  if (taf.status !== "cancelled") return cancelRule(taf, places);
  return places?.get(taf.id) === "cancelled";
}

/** Why a TAF that could be amended or cancelled no longer can. */
export function notStandingReason(taf: TafPublic, places: TafPlaces): string {
  if (places === null) return "We cannot tell which TAF is in force.";
  const place = places.get(taf.id);
  if (taf.status === "cancelled" || place === "cancelled") {
    return "This TAF was cancelled.";
  }
  if (taf.status === "superseded" || place === "replaced") {
    return "A later TAF replaced this one.";
  }
  return "This TAF is no longer in force.";
}

/** Whether the lists say something else about a TAF than the page that shows it. */
export function hasMoved(
  shown: TafPublic,
  listed: TafPublic | undefined
): boolean {
  const place = shown.place ?? null;
  // Only a TAF that counts is always listed; an old one leaves the newest fifty.
  if (!listed) return place !== null && place !== "replaced";
  return listed.status !== shown.status || (listed.place ?? null) !== place;
}

export function canEditDraft(taf: TafPublic, me: string | null): boolean {
  return taf.status === "draft" && me !== null && taf.drafted_by === me;
}

/** A draft, or a TAF that can no longer be issued, also after its check. */
export function canDiscard(
  taf: TafPublic & { overtaken?: boolean },
  me: string | null
): boolean {
  if (canEditDraft(taf, me)) return true;
  const stranded =
    taf.status === "checked" &&
    (taf.overtaken === true || taf.stopped === true);
  return stranded && me !== null && taf.drafted_by === me;
}

export type TafSection = "waiting" | "issued" | "upcoming" | "recent";

export function sectionOf(
  taf: TafPublic,
  now: Date,
  places: TafPlaces
): TafSection {
  if (taf.status === "draft" || taf.status === "checked") {
    return new Date(taf.valid_to) > now ? "waiting" : "recent";
  }
  if (!cancelRule(taf, places)) return "recent";
  return places?.get(taf.id) === "next" ? "upcoming" : "issued";
}

export function statusLabel(
  taf: TafPublic,
  now: Date,
  place?: TafPlace
): string {
  if (place === "replaced") return "Replaced by a later TAF";
  switch (taf.status) {
    case "draft":
      return "Draft, waiting for a check";
    case "checked":
      return "Checked, ready to issue";
    case "issued":
      return new Date(taf.valid_to) > now ? "Issued" : "Expired";
    case "cancelled":
      return "Cancelled";
    case "superseded":
      return "Superseded by an amendment";
    default:
      return "Discarded";
  }
}

function hoursMinutes(minutes: number): string {
  const total = Math.abs(minutes);
  return `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")} min`;
}

/** The recorded lead time, in words; a late issue says so. */
export function leadTimeText(minutes: number | null): string {
  if (minutes === null) return "";
  if (minutes < 0) {
    return `issued ${hoursMinutes(minutes)} late, after its validity began`;
  }
  return `issued ${hoursMinutes(minutes)} before validity`;
}

/**
 * The lead time of an issued TAF, in words. An amendment of a running TAF begins at
 * the moment it is drafted, so it is always issued after that: it is not late.
 */
export function issuedLeadText(taf: TafPublic): string {
  const minutes = taf.lead_time_minutes;
  if (taf.message_type === "AMD" && minutes !== null && minutes < 0) return "";
  return leadTimeText(minutes);
}

/** The parts of a TAF that an amendment can change, in the words of the form. */
const PART_WORDS: Record<string, string> = {
  base: "base forecast",
  changes: "change groups",
  valid_from: "start of validity",
  valid_to: "end of validity",
};

export function changedText(delta: NonNullable<TafPublic["delta"]>): string {
  const parts = Object.values(delta).flat();
  if (parts.length === 0) return "Nothing";
  const text = parts.map((part) => PART_WORDS[part] ?? part).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The lead time an issue made right now would record. */
export function previewLeadMinutes(taf: TafPublic, now: Date): number {
  return Math.floor(
    (new Date(taf.valid_from).getTime() - now.getTime()) / 60_000
  );
}

export function validateReason(reason: string): string | null {
  const text = reason.trim();
  if (text === "") return "Give the reason";
  if (text.length > 300) return "A reason is at most 300 characters";
  return aftnTextError(text, "A reason");
}

function detailOf(error: unknown): string | null {
  if (error && typeof error === "object" && "data" in error) {
    const data = error.data;
    if (data && typeof data === "object" && "detail" in data) {
      return typeof data.detail === "string" ? data.detail : null;
    }
  }
  return null;
}

/** Plain words for a failed action; the API's own sentence is kept when it has one. */
export function tafActionError(error: unknown): string {
  const detail = detailOf(error);
  switch (errorStatus(error)) {
    case 403:
      // The API says which rule refused (two-person rule, a missing key, drafter only).
      return detail ?? "You are not allowed to do that.";
    case 404:
      return "This TAF no longer exists. Reload the list.";
    case 412:
      return detail ?? NOT_THIS_ACCOUNT;
    case 409:
      return `${detail ?? "This TAF changed after you read it."} Reload it and read it again before you continue.`;
    case 422:
      return detail ?? "The API refused the TAF. Check the fields.";
    default:
      return "Something went wrong. Try again.";
  }
}
