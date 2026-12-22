/**
 * What a refused plain form post keeps: the typed fields and why it was
 * refused. It rides in short-lived httpOnly cookies on the form's own path (a
 * note can be longer than one cookie), so it works with scripts off and never
 * appears in an address.
 */

export interface Draft {
  /** What the form was about, for example the log id. */
  about: string;
  fields: Record<string, string>;
  reason: string;
}

export const DRAFT_COOKIES = [
  "ops_draft0",
  "ops_draft1",
  "ops_draft2",
] as const;
export const DRAFT_MAX_AGE = 300;
const CHUNK = 3500;

function encode(draft: Draft): string {
  const bytes = new TextEncoder().encode(JSON.stringify(draft));
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
}

/** One value for each cookie name; "" for a cookie to clear. */
export function draftCookies(draft: Draft): [string, string][] {
  let text = encode(draft);
  if (text.length > CHUNK * DRAFT_COOKIES.length) {
    // Far over any field's limit: keep the reason, not the text.
    text = encode({ ...draft, fields: {} });
  }
  return DRAFT_COOKIES.map((name, i) => [
    name,
    text.slice(i * CHUNK, (i + 1) * CHUNK),
  ]);
}

export function draftFrom(
  read: (name: string) => string | undefined
): Draft | null {
  const text = DRAFT_COOKIES.map((name) => read(name) ?? "").join("");
  if (!text) return null;
  try {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Draft;
    return typeof value.reason === "string" && typeof value.about === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}
