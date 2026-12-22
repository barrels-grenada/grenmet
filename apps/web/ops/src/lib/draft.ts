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

export const DRAFT_COOKIES = [
  "ops_draft0",
  "ops_draft1",
  "ops_draft2",
] as const;
export const DRAFT_MAX_AGE = 300;
/** Which page holds a draft, on "/" so that sign-out can clear it. */
export const DRAFT_PATH_COOKIE = "ops_draft_at";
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
      ? value
      : null;
  } catch {
    return null;
  }
}
