import { env } from "@/lib/env";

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
 * Deployed, the names carry browser-enforced prefixes, so another barrels.gd
 * host or a plain-http page cannot set them. Both need `Secure` on every write,
 * including a clearing one. `__Host-` also needs `Path=/`, so only the path
 * marker can have it.
 */
export const DRAFT_COOKIES_SECURE = env.NODE_ENV === "production";
const CHUNK_PREFIX = DRAFT_COOKIES_SECURE ? "__Secure-" : "";
export const DRAFT_COOKIES = [0, 1, 2].map(
  (i) => `${CHUNK_PREFIX}ops_draft${i}`
);
export const DRAFT_MAX_AGE = 300;
/** Which page holds a draft, on "/" so that sign-out can clear it. */
export const DRAFT_PATH_COOKIE = `${DRAFT_COOKIES_SECURE ? "__Host-" : ""}ops_draft_at`;
/**
 * The only sentences a kept reason may be. A cookie value is never shown as
 * written: anything else is dropped, and the page says its own words.
 */
export const DRAFT_REASONS: readonly string[] = [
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
  "Your session ended. Sign in again.",
];
/** The only typed fields worth keeping; anything else posted is dropped. */
const KEPT = ["from", "to", "note"];
const CHUNK = 3500;

function encode(draft: Draft): string {
  const bytes = new TextEncoder().encode(JSON.stringify(draft));
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
}

/** One value for each cookie name; "" for a cookie to clear. */
export function draftCookies(draft: Draft): [string, string][] {
  const fields = Object.fromEntries(
    Object.entries(draft.fields).filter(([name]) => KEPT.includes(name))
  );
  let text = encode({ ...draft, fields });
  if (text.length > CHUNK * DRAFT_COOKIES.length) {
    // Far over any field's limit: keep the reason, not the text.
    text = encode({ ...draft, fields: {} });
  }
  return DRAFT_COOKIES.map((name, i) => [
    name,
    text.slice(i * CHUNK, (i + 1) * CHUNK),
  ]);
}

function isFields(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((field) => typeof field === "string")
  );
}

/** The kept draft, only for the person who typed it and what it was about. */
export function draftFor(
  read: (name: string) => string | undefined,
  { about, by }: { about: string; by: string }
): Draft | null {
  const text = DRAFT_COOKIES.map((name) => read(name) ?? "").join("");
  if (!text) return null;
  try {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Draft;
    return value.by === by &&
      value.about === about &&
      typeof value.reason === "string" &&
      isFields(value.fields)
      ? {
          ...value,
          reason: DRAFT_REASONS.includes(value.reason) ? value.reason : "",
        }
      : null;
  } catch {
    return null;
  }
}
