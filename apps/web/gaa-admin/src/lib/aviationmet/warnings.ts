import type { WarningCreate, WarningPublic } from "@barrelsgd/api-client";
import { warningCreateSchema } from "@barrelsgd/api-client";

/**
 * Form rules for aerodrome and wind-shear warnings. They mirror
 * `apps/api/fastapi/src/aviationmet/schemas.py`; the API stays the authority and
 * its 422 answers are shown beside the field too.
 */

export const MAX_VALIDITY_MS = 24 * 3_600_000;
export const MAX_LEAD_MS = 24 * 3_600_000;
export const PAST_TOLERANCE_MS = 10 * 60_000;

export const KINDS = [
  { value: "aerodrome", label: "Aerodrome warning" },
  { value: "wind_shear", label: "Wind-shear warning" },
] as const;

export const PHENOMENA = [
  "thunderstorm",
  "hail",
  "heavy_rain",
  "tropical_cyclone",
  "strong_surface_wind",
  "gusts",
  "squall",
  "sandstorm",
  "duststorm",
  "freezing_precipitation",
  "snow",
  "frost",
  "wind_shear",
] as const;

export const TRENDS = [
  { value: "no_change", label: "No change" },
  { value: "intensifying", label: "Intensifying" },
  { value: "weakening", label: "Weakening" },
] as const;

export interface WarningFormValues {
  aerodrome: string;
  gust: string;
  kind: string;
  observed: boolean;
  phenomenon: string;
  remarks: string;
  runway: string;
  trend: string;
  validFrom: string;
  validTo: string;
  windDirection: string;
  windSpeed: string;
}

export type FieldErrors = Partial<Record<keyof WarningFormValues, string>>;

/** MBIA, the aerodrome GMS warns for. A form starts on it; it stays editable. */
export const HOME_AERODROME = "TGPY";

/**
 * A new warning. What the forecaster judges (phenomenon, trend, wind, observed)
 * starts unset, so nobody saves a hazard they did not choose.
 */
export const EMPTY_FORM: WarningFormValues = {
  aerodrome: HOME_AERODROME,
  gust: "",
  kind: "aerodrome",
  observed: false,
  phenomenon: "",
  remarks: "",
  runway: "",
  trend: "",
  validFrom: "",
  validTo: "",
  windDirection: "",
  windSpeed: "",
};

const AFTN_TEXT = /^[A-Za-z0-9 \-?:().,'/+]*$/u;
const RUNWAY = /^[0-9]{2}[LRClrc]?(\/[0-9]{2}[LRClrc]?)?$/u;
const ICAO = /^[A-Z]{4}$/u;
const DIGITS = /^\d+$/u;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;

/** Free text goes into the message sent over AFTN. Null when acceptable. */
export function aftnTextError(value: string, name: string): string | null {
  if (!AFTN_TEXT.test(value)) {
    return `${name} use letters, digits, spaces and - ? : ( ) . , ' / + only`;
  }
  const upper = value.toUpperCase();
  if (upper.includes("NNNN") || upper.includes("ZCZC")) {
    return `${name} cannot contain NNNN or ZCZC`;
  }
  return null;
}

/** A `datetime-local` value is read as UTC, the desk clock. */
export function parseUtcInput(value: string): Date | null {
  if (!LOCAL_TIME.test(value)) return null;
  const date = new Date(`${value}:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function toUtcInput(date: Date): string {
  return date.toISOString().slice(0, 16);
}

function intField(
  raw: string,
  name: string,
  max: number
): { error?: string; value?: number } {
  const text = raw.trim();
  if (text === "") return {};
  if (!DIGITS.test(text)) return { error: `${name} is a whole number` };
  const value = Number(text);
  if (value > max) return { error: `${name} is at most ${max}` };
  return { value };
}

function startError(from: Date, now: Date): string | undefined {
  if (from.getTime() < now.getTime() - PAST_TOLERANCE_MS) {
    return "The start may be at most 10 minutes ago";
  }
  if (from.getTime() > now.getTime() + MAX_LEAD_MS) {
    return "The start may be at most 24 hours ahead";
  }
  return undefined;
}

function endError(from: Date, to: Date, now: Date): string | undefined {
  if (to <= from) return "The end must be after the start";
  if (to.getTime() - from.getTime() > MAX_VALIDITY_MS) {
    return "A warning is valid for at most 24 hours";
  }
  if (to <= now) return "This warning has already ended";
  return undefined;
}

function validityErrors(
  from: Date | null,
  to: Date | null,
  now: Date
): FieldErrors {
  const errors: FieldErrors = {};
  const start = from ? startError(from, now) : "Give the start time in UTC";
  let end: string | undefined;
  if (!to) end = "Give the end time in UTC";
  else if (from) end = endError(from, to, now);
  if (start) errors.validFrom = start;
  if (end) errors.validTo = end;
  return errors;
}

interface IntResult {
  error?: string;
  value?: number;
}

function windErrors(
  speed: IntResult,
  gust: IntResult,
  direction: IntResult
): FieldErrors {
  const errors: FieldErrors = {};
  if (speed.error) errors.windSpeed = speed.error;
  if (gust.error) errors.gust = gust.error;
  if (direction.error) errors.windDirection = direction.error;
  else if (direction.value !== undefined && speed.value === undefined) {
    errors.windDirection = "A wind direction needs a wind speed";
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

export function validateWarningForm(
  values: WarningFormValues,
  now: Date
): { errors: FieldErrors; payload?: WarningCreate } {
  const errors: FieldErrors = {};
  const aerodrome = values.aerodrome.trim().toUpperCase();
  if (!ICAO.test(aerodrome)) {
    errors.aerodrome = "The aerodrome is a four-letter ICAO indicator";
  }
  if (values.phenomenon === "") {
    errors.phenomenon = "Choose the phenomenon";
  } else if (
    (values.kind === "wind_shear") !==
    (values.phenomenon === "wind_shear")
  ) {
    errors.phenomenon = "Only a wind-shear warning is about wind shear";
  }
  if (values.trend === "") errors.trend = "Choose the trend";

  const speed = intField(values.windSpeed, "Wind speed", 250);
  const gust = intField(values.gust, "Gust", 250);
  const direction = intField(values.windDirection, "Wind direction", 360);
  Object.assign(errors, windErrors(speed, gust, direction));

  const runway = values.runway.trim();
  if (runway !== "" && (runway.length > 10 || !RUNWAY.test(runway))) {
    errors.runway = "A runway is a designator such as 10, 28L or 10/28";
  }
  const remarks = values.remarks.trim();
  if (remarks.length > 300)
    errors.remarks = "Remarks are at most 300 characters";
  else {
    const problem = aftnTextError(remarks, "Remarks");
    if (problem) errors.remarks = problem;
  }

  const from = parseUtcInput(values.validFrom);
  const to = parseUtcInput(values.validTo);
  Object.assign(errors, validityErrors(from, to, now));

  if (Object.keys(errors).length > 0 || !from || !to) return { errors };

  const parsed = warningCreateSchema.safeParse({
    aerodrome,
    gust_kt: gust.value ?? null,
    kind: values.kind,
    observed: values.observed,
    phenomenon: values.phenomenon,
    remarks: remarks === "" ? null : remarks,
    runway: runway === "" ? null : runway,
    trend: values.trend,
    valid_from: from.toISOString(),
    valid_to: to.toISOString(),
    wind_direction_deg: direction.value ?? null,
    wind_speed_kt: speed.value ?? null,
  });
  if (!parsed.success) {
    return { errors: { remarks: "Check the fields and try again" } };
  }
  return { errors, payload: parsed.data };
}

/** The cancel reason is free text sent over AFTN. */
export function validateCancelReason(reason: string): string | null {
  const text = reason.trim();
  if (text.length > 300) return "A reason is at most 300 characters";
  return aftnTextError(text, "A reason");
}

export function isInForce(warning: WarningPublic, now: Date): boolean {
  return (
    warning.status === "issued" &&
    new Date(warning.valid_from) <= now &&
    new Date(warning.valid_to) > now
  );
}

/** Issued ahead of its validity: not in force yet, not expired. */
export function isUpcoming(warning: WarningPublic, now: Date): boolean {
  return warning.status === "issued" && new Date(warning.valid_from) > now;
}

export type DeskSection = "in_force" | "upcoming" | "waiting" | "recent";

/** The one section a warning belongs to. */
export function sectionOf(warning: WarningPublic, now: Date): DeskSection {
  if (isInForce(warning, now)) return "in_force";
  if (isUpcoming(warning, now)) return "upcoming";
  const waiting = warning.status === "draft" || warning.status === "checked";
  if (waiting && new Date(warning.valid_to) > now) return "waiting";
  return "recent";
}

/** "Issued" past its end reads Expired until the worker moves it. */
export function statusLabel(warning: WarningPublic, now: Date): string {
  if (isUpcoming(warning, now)) {
    return `Issued, starts ${formatDesk(warning.valid_from)}`;
  }
  if (warning.status === "issued" && !isInForce(warning, now)) return "Expired";
  switch (warning.status) {
    case "draft":
      return "Draft, waiting for a check";
    case "checked":
      return "Checked, ready to issue";
    case "issued":
      return "In force";
    case "cancelled":
      return "Cancelled";
    case "superseded":
      return "Superseded";
    case "discarded":
      return "Discarded";
    default:
      return "Expired";
  }
}

export function countdown(validTo: string, now: Date): string {
  const left = new Date(validTo).getTime() - now.getTime();
  if (left <= 0) return "Expired";
  const minutes = Math.ceil(left / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = String(minutes % 60).padStart(2, "0");
  return hours > 0 ? `${hours} h ${rest} min left` : `${minutes} min left`;
}

/** UTC first ("1430Z 10 Dec"), Grenada time beside it. */
export function formatDesk(iso: string): string {
  const date = new Date(iso);
  const utc = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
  }).formatToParts(date);
  const part = (type: string) => utc.find((p) => p.type === type)?.value ?? "";
  const local = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    timeZone: "America/Grenada",
  })
    .format(date)
    .replace(":", "");
  return `${part("hour")}${part("minute")}Z ${part("day")} ${part("month")} (${local} Grenada)`;
}

export interface Reason {
  allowed: boolean;
  reason?: string;
}

const ENDED =
  "This warning's validity has ended, so it can no longer be checked or issued.";

/** `secondPerson` is the organisation setting; unknown reads as on, the stricter view. */
export function checkRule(
  warning: WarningPublic,
  me: string | null,
  now: Date,
  secondPerson = true
): Reason {
  if (warning.status !== "draft") return { allowed: false };
  if (new Date(warning.valid_to) <= now) {
    return { allowed: false, reason: ENDED };
  }
  if (me === null) return { allowed: false, reason: "Checking who you are" };
  if (secondPerson && warning.drafted_by === me) {
    return {
      allowed: false,
      reason: "You drafted this warning, so another forecaster must check it.",
    };
  }
  return { allowed: true };
}

export function issueRule(
  warning: WarningPublic,
  me: string | null,
  now: Date,
  secondPerson = true
): Reason {
  if (
    (warning.status === "draft" || warning.status === "checked") &&
    new Date(warning.valid_to) <= now
  ) {
    return { allowed: false, reason: ENDED };
  }
  if (warning.status === "draft") {
    return {
      allowed: false,
      reason: secondPerson
        ? "A second forecaster must check it first."
        : "Check it first.",
    };
  }
  if (warning.status !== "checked") return { allowed: false };
  if (me === null) return { allowed: false, reason: "Checking who you are" };
  // The database still refuses an issuer who also checked until the contract
  // migration of #4115 ships, so the desk offers no self-issue even when off.
  if (warning.checked_by === me) {
    return {
      allowed: false,
      reason: secondPerson
        ? "You checked this warning, so someone else must issue it."
        : "You checked this warning. Self-issue is not available yet, so someone else must issue it.",
    };
  }
  return { allowed: true };
}

export function errorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}

/** Plain words for a failed action. */
export function actionErrorMessage(error: unknown): string {
  switch (errorStatus(error)) {
    case 403:
      return "You are not allowed to do that. If your organisation requires a second person, someone else must check, and the checker cannot issue.";
    case 404:
      return "This warning no longer exists. Reload the list.";
    case 409:
      return "This warning changed after you read it. Reload it and read it again before you continue.";
    case 422:
      return "The API refused the warning. Check the fields.";
    default:
      return "Something went wrong. Try again.";
  }
}

export const CHECK_KEY = "aviationmet.warnings.check";
export const ISSUE_KEY = "aviationmet.warnings.issue";
export const CANCEL_KEY = "aviationmet.warnings.cancel";

export interface DeskAccess {
  canCancel: boolean;
  canCheck: boolean;
  canIssue: boolean;
}

/**
 * What the desk shows. It only hides buttons; the API checks the key on every
 * call. `keys` come from `/aviationmet/org/access/me`, the caller's keys in the
 * chosen organisation (staff roles never hold these). Unknown access (not loaded, or failed) shows nothing: no superuser
 * bypass, the product has none.
 */
export function deskAccess(keys: readonly string[] | undefined): DeskAccess {
  const held = new Set((keys ?? []).map((key) => key.toLowerCase()));
  const canIssue = held.has(ISSUE_KEY);
  const canCancel = held.has(CANCEL_KEY);
  return { canCancel, canCheck: held.has(CHECK_KEY), canIssue };
}
