import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { LOG_START_WORDS } from "@/lib/log-start-words";

/**
 * What a refused plain form post keeps: the typed fields and why it was
 * refused. It rides in short-lived httpOnly cookies on the form's own path (a
 * note can be longer than one cookie), so it works with scripts off and never
 * appears in an address. A duty desk is shared, so it belongs to one person:
 * only they are shown it, and signing out clears it.
 */

export interface Draft {
  /** What the form was about, for example the log id. */
  about: string;
  /** The user id of the person who typed it. */
  by: string;
  fields: Record<string, string>;
  reason: string;
}

/**
 * Deployed, the names carry browser-enforced prefixes. `__Secure-` (the field
 * cookies) stops only plain-http pages from setting them; `__Host-` also stops
 * other hosts, and only the path marker can have it, since it needs `Path=/`.
 * Both need `Secure` on every write, including a clearing one. The draft is
 * signed, so a value this server did not write is not shown.
 */
export const DRAFT_COOKIES_SECURE = env.NODE_ENV === "production";
const CHUNK_PREFIX = DRAFT_COOKIES_SECURE ? "__Secure-" : "";
export const DRAFT_COOKIES = [0, 1, 2].map(
  (i) => `${CHUNK_PREFIX}ops_draft${i}`
);
export const DRAFT_MAX_AGE = 300;
/** Which page holds a draft, on "/" so that sign-out can clear it. */
export const DRAFT_PATH_COOKIE = `${DRAFT_COOKIES_SECURE ? "__Host-" : ""}ops_draft_at`;
export const LOG_DRAFT_COOKIES = [0, 1, 2].map(
  (i) => `${CHUNK_PREFIX}ops_log_draft${i}`
);
export const LOG_DRAFT_PATH_COOKIE = `${DRAFT_COOKIES_SECURE ? "__Host-" : ""}ops_log_draft_at`;

export function draftCookieNames(about: string) {
  return about.endsWith("/log")
    ? { chunks: LOG_DRAFT_COOKIES, marker: LOG_DRAFT_PATH_COOKIE }
    : { chunks: DRAFT_COOKIES, marker: DRAFT_PATH_COOKIE };
}

export const SIGNED_OUT_REASON = "Your session ended. Sign in again.";
/**
 * The only sentences a kept reason may be. A cookie value is never shown as
 * written: anything else is dropped, and the page says its own words.
 */
export const DRAFT_REASONS: readonly string[] = [
  ...Object.values(LOG_START_WORDS),
  "This shift already has a handover. Open it, or withdraw it first.",
  "That log is archived, or this shift already has a handover. Check the list.",
  "This log is archived",
  "The shift cannot end in the future",
  "The shift must end after it starts",
  "A handover covers at most 31 days",
  "Keep the note to 2000 characters",
  "Give the date and time",
  "Not a real date",
  "Your role does not allow this. Ask an administrator for access.",
  "Organisation not found.",
  SIGNED_OUT_REASON,
];
const ENDED = /[.!?]$/u;

/** The API's sentences and those of the field checks come without a full stop. */
export function sentence(text: string): string {
  return ENDED.test(text) ? text : `${text}.`;
}

/** The only typed fields worth keeping; anything else posted is dropped. */
const KEPT = ["from", "to", "note"];
const CHUNK = 3500;
/** What is signed: the draft and when it was made (epoch milliseconds). */
type Signed = Draft & { at: number };
/** A base64 SHA-256 and the dot before it. */
const SEAL_LENGTH = 45;

/**
 * Signs a draft with a key of its own, derived from the sign-in secret. With
 * no secret nobody can be signed in, so there is no draft to keep or read.
 */
function signature(text: string): string | null {
  const secret = env.OPS_SSO_CLIENT_SECRET;
  if (!secret) return null;
  const key = createHmac("sha256", secret).update("ops-draft-cookie").digest();
  return createHmac("sha256", key).update(text).digest("base64");
}

/** The cookie text with its signature; "" when it cannot be signed. */
export function seal(text: string): string {
  const signed = signature(text);
  return signed ? `${text}.${signed}` : "";
}

/** The signed text, or "" when the signature is not this server's. */
function unseal(value: string): string {
  const text = value.slice(0, value.lastIndexOf("."));
  const expected = Buffer.from(seal(text));
  const given = Buffer.from(value);
  const same =
    given.length === expected.length && timingSafeEqual(given, expected);
  return same ? text : "";
}

function encode(draft: Signed): string {
  const bytes = new TextEncoder().encode(JSON.stringify(draft));
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
}

/** One value for each cookie name; "" for a cookie to clear. */
export function draftCookies(draft: Draft): [string, string][] {
  const { chunks } = draftCookieNames(draft.about);
  const allowed = draft.about.endsWith("/log") ? ["name", "edit_rule"] : KEPT;
  const fields = Object.fromEntries(
    Object.entries(draft.fields).filter(([name]) => allowed.includes(name))
  );
  const at = Date.now();
  let text = encode({ ...draft, fields, at });
  if (text.length + SEAL_LENGTH > CHUNK * chunks.length) {
    // Far over any field's limit: keep the reason, not the text.
    text = encode({ ...draft, fields: {}, at });
  }
  const sealed = seal(text);
  return chunks.map((name, i) => [
    name,
    sealed.slice(i * CHUNK, (i + 1) * CHUNK),
  ]);
}

function isFields(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((field) => typeof field === "string")
  );
}

/** The signature, not only the cookie's lifetime, sets how long a draft lasts. */
function isFresh(at: unknown): boolean {
  return typeof at === "number" && Date.now() - at <= DRAFT_MAX_AGE * 1000;
}

type ReadCookie = (name: string) => string | undefined;

function readDraft(
  read: ReadCookie,
  by: string,
  chunks = DRAFT_COOKIES
): Draft | null {
  const text = unseal(chunks.map((name) => read(name) ?? "").join(""));
  if (!text) return null;
  try {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const { at, ...value } = JSON.parse(
      new TextDecoder().decode(bytes)
    ) as Signed;
    return isFresh(at) &&
      value.by === by &&
      typeof value.about === "string" &&
      typeof value.reason === "string" &&
      isFields(value.fields)
      ? {
          ...value,
          reason: DRAFT_REASONS.includes(value.reason)
            ? sentence(value.reason)
            : "",
        }
      : null;
  } catch {
    return null;
  }
}

/** Sign-in returns to a path without the log picker query. */
export function draftLogAfterSignIn(read: ReadCookie, by: string) {
  const draft = readDraft(read, by);
  return draft?.reason === SIGNED_OUT_REASON ? draft.about : undefined;
}

/** The kept draft, only for the person who typed it and what it was about. */
export function draftFor(
  read: ReadCookie,
  { about, by }: { about: string; by: string }
): Draft | null {
  const draft = readDraft(read, by, draftCookieNames(about).chunks);
  return draft?.about === about ? draft : null;
}
