/**
 * The rules of the one Barrels privacy choice (#2703). Pure functions only:
 * no imports, no browser globals, so the static barrels.gd build can copy this
 * file the way it copies `analytics-policy.ts`. The browser side (reading and
 * writing the cookie and the local key) is `consent-store.ts`.
 *
 * What is stored: the choice, the version of what we collect, and when the
 * choice was made. Nothing about the person.
 */

export type ConsentChoice = "accepted" | "declined";

export interface ConsentRecord {
  readonly choice: ConsentChoice;
  /** Milliseconds since the epoch when the person chose. */
  readonly decidedAt: number;
}

/**
 * Raise it when what we collect changes: every stored choice of an older
 * version is ignored, so people are asked again. The local key carries the
 * same number in its name.
 */
export const CONSENT_VERSION = 1;
/** Six months: after this an Accept is asked again. A Decline does not lapse. */
export const CONSENT_MAX_AGE_MS = 183 * 24 * 60 * 60 * 1000;
/** The longest a browser keeps a cookie (400 days); a Decline's cookie asks for it. */
export const DECLINE_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
/** The per-site fallback, in the format the apps have stored since v1. */
export const CONSENT_LOCAL_KEY = `barrels-analytics-consent-v${CONSENT_VERSION}`;
export const CONSENT_COOKIE = "barrels_consent";
/**
 * Staging hosts sit under `.barrels.gd` too, so they receive the production
 * cookie. A separate name keeps a choice made on staging apart from it.
 */
export const CONSENT_COOKIE_STAGING = "barrels_consent_staging";

const BARRELS_HOST = "barrels.gd";
const STAGING_HOST = "staging.barrels.gd";
const COOKIE_VALUE = /^(\d+)\.(accepted|declined)\.(\d{1,15})$/u;

function isHostOrSubdomain(hostname: string, parent: string): boolean {
  return hostname === parent || hostname.endsWith(`.${parent}`);
}

export interface ConsentScope {
  /** The cookie name on this host. */
  readonly cookie: string;
  /** The `Domain` attribute, or null for a host-only cookie. */
  readonly domain: string | null;
}

/**
 * Where a choice made on `hostname` applies. The apps on `*.barrels.gd` that
 * use this module share one choice, staging shares its own, and any other host
 * (a client's own domain, localhost) keeps a choice of its own. The static
 * barrels.gd site uses this module too, built to `dist/consent.js`.
 */
export function consentScope(hostname: string): ConsentScope {
  const host = hostname.toLowerCase();
  if (isHostOrSubdomain(host, STAGING_HOST))
    return { cookie: CONSENT_COOKIE_STAGING, domain: `.${STAGING_HOST}` };
  if (isHostOrSubdomain(host, BARRELS_HOST))
    return { cookie: CONSENT_COOKIE, domain: `.${BARRELS_HOST}` };
  return { cookie: CONSENT_COOKIE, domain: null };
}

/**
 * A choice counts from the moment it was made. An Accept lapses six months
 * later; a Decline never does, or analytics that is on by default outside the
 * EU and UK would switch itself back on for a person who said no.
 */
export function consentCurrent(record: ConsentRecord, now: number): boolean {
  const { choice, decidedAt } = record;
  return (
    Number.isSafeInteger(decidedAt) &&
    decidedAt <= now &&
    (choice === "declined" || now < decidedAt + CONSENT_MAX_AGE_MS)
  );
}

/** The cookie value: `<version>.<choice>.<decided at>`. */
export function serializeConsent(record: ConsentRecord): string {
  return `${CONSENT_VERSION}.${record.choice}.${Math.trunc(record.decidedAt)}`;
}

/** Null for anything malformed, of another version, from the future or expired. */
export function parseConsentCookie(
  value: string | null | undefined,
  now: number
): ConsentRecord | null {
  const match = COOKIE_VALUE.exec(value ?? "");
  if (!match || Number(match[1]) !== CONSENT_VERSION) return null;
  const decidedAt = Number(match[3]);
  const record = { choice: match[2] as ConsentChoice, decidedAt };
  return consentCurrent(record, now) ? record : null;
}

/** The local fallback, `{"value": <choice>, "expires": <decided at + six months>}`. */
export function serializeLocalConsent(record: ConsentRecord): string {
  return JSON.stringify({
    value: record.choice,
    expires: Math.trunc(record.decidedAt) + CONSENT_MAX_AGE_MS,
  });
}

export function parseLocalConsent(
  raw: string | null | undefined,
  now: number
): ConsentRecord | null {
  if (!raw) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!(stored && typeof stored === "object")) return null;
  const { value, expires } = stored as { value?: unknown; expires?: unknown };
  if (
    !(value === "accepted" || value === "declined") ||
    typeof expires !== "number"
  )
    return null;
  const decidedAt = expires - CONSENT_MAX_AGE_MS;
  const record: ConsentRecord = { choice: value, decidedAt };
  return consentCurrent(record, now) ? record : null;
}

/** Every value of `name` in a `document.cookie` string (a name can repeat). */
export function cookieValues(cookies: string, name: string): string[] {
  const values: string[] = [];
  for (const part of cookies.split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    values.push(part.slice(index + 1).trim());
  }
  return values;
}

/** The later choice; when two were made at the same instant, Decline. */
function later(
  a: ConsentRecord | null,
  b: ConsentRecord | null
): ConsentRecord | null {
  if (!(a && b)) return a ?? b;
  if (a.decidedAt !== b.decidedAt) return a.decidedAt > b.decidedAt ? a : b;
  return a.choice === "declined" ? a : b;
}

export interface StoredConsent {
  /** The `document.cookie` string. */
  readonly cookies: string;
  readonly hostname: string;
  /** The raw value of the local key, or null. */
  readonly local: string | null;
}

/**
 * The choice in force: the newest valid one of the shared cookie and this
 * site's local key, so a choice changed on another Barrels site wins over an
 * older local copy.
 */
export function resolveConsent(
  stored: StoredConsent,
  now: number
): ConsentRecord | null {
  let newest = parseLocalConsent(stored.local, now);
  const { cookie } = consentScope(stored.hostname);
  for (const value of cookieValues(stored.cookies, cookie))
    newest = later(newest, parseConsentCookie(value, now));
  return newest;
}

/**
 * The `Set-Cookie`-style string for `document.cookie`. `Secure` is left out
 * only on plain http (local development), where a browser would drop it.
 */
export function consentCookie(
  record: ConsentRecord,
  location: { readonly hostname: string; readonly protocol: string },
  now: number
): string {
  const { cookie, domain } = consentScope(location.hostname);
  const lifetime =
    record.choice === "declined"
      ? DECLINE_COOKIE_MAX_AGE_MS
      : CONSENT_MAX_AGE_MS;
  const remaining = record.decidedAt + lifetime - now;
  const maxAge = Math.max(0, Math.floor(remaining / 1000));
  return [
    `${cookie}=${serializeConsent(record)}`,
    `Max-Age=${maxAge}`,
    "Path=/",
    "SameSite=Lax",
    ...(domain ? [`Domain=${domain}`] : []),
    ...(location.protocol === "https:" ? ["Secure"] : []),
  ].join("; ");
}

/** Do Not Track values that mean "do not track" (`1`, or `yes` in old Firefox). */
function dntOn(value: unknown): boolean {
  return value === "1" || value === "yes";
}

export interface BrowserSignals {
  /** `navigator.doNotTrack`. */
  readonly doNotTrack?: string | null;
  /** `navigator.globalPrivacyControl`. */
  readonly globalPrivacyControl?: boolean;
  /** `navigator.msDoNotTrack` (old Internet Explorer and Edge). */
  readonly msDoNotTrack?: string | null;
  /** `window.doNotTrack` (old Safari and Internet Explorer). */
  readonly windowDoNotTrack?: string | null;
}

/** Global Privacy Control and Do Not Track, in any of its forms, count as Decline. */
export function signalsDecline(signals: BrowserSignals): boolean {
  return (
    signals.globalPrivacyControl === true ||
    dntOn(signals.doNotTrack) ||
    dntOn(signals.msDoNotTrack) ||
    dntOn(signals.windowDoNotTrack)
  );
}

/** A browser signal overrides a saved Accept; it never turns into an Accept. */
export function effectiveConsent(
  saved: ConsentChoice | null,
  signalled: boolean
): ConsentChoice | null {
  return signalled ? "declined" : saved;
}

/** What a choice covers. One Accept or Decline answers all three. */
export const CONSENT_PURPOSES = [
  "analytics",
  "marketing",
  "personalisation",
] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/**
 * Cloudflare `CF-IPCountry` codes where the popup starts denied: the EU, the
 * other EEA states (the same law applies there), the UK, Gibraltar and the Crown dependencies.
 */
export const OPT_IN_COUNTRIES: ReadonlySet<string> = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  // EU territory that Cloudflare reports under its own code: Aland and the
  // French outermost regions.
  "AX",
  "GF",
  "GP",
  "MF",
  "MQ",
  "RE",
  "YT",
  // The rest of the EEA.
  "IS",
  "LI",
  "NO",
  // Svalbard, part of Norway under its own code.
  "SJ",
  "GB",
  // Gibraltar and the three Crown dependencies.
  "GI",
  "GG",
  "IM",
  "JE",
]);

const COUNTRY_CODE = /^[A-Z]{2}$/u;

/**
 * What applies before the person chooses: Accept outside the EU and UK, Decline
 * inside them. A missing or unreadable country (no Cloudflare header, `XX`,
 * `T1`) is treated as inside: when we cannot tell, we do not track.
 */
export function defaultConsentForCountry(
  country: string | null | undefined
): ConsentChoice {
  const code = (country ?? "").trim().toUpperCase();
  if (!COUNTRY_CODE.test(code) || code === "XX" || code === "T1")
    return "declined";
  return OPT_IN_COUNTRIES.has(code) ? "declined" : "accepted";
}

/** Every purpose follows the one choice. */
export function purposeAllowed(
  _purpose: ConsentPurpose,
  choice: ConsentChoice | null
): boolean {
  return choice === "accepted";
}

/**
 * Cookieless counting (no cookie, no identifier, no IP stored) runs whatever
 * the choice and whatever the browser signal. Only identified linking and GA4
 * cookies follow the choice.
 */
export function cookielessCountingAllowed(): true {
  return true;
}
