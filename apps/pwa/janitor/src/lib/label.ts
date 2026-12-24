// What an area's QR label says. The label holds a link ending in `/a/<token>`;
// the token is the signed value the API checks. A bare token also works, so a
// label printed without the link still scans.

const MAX_TOKEN_LENGTH = 100;
const LINK_PATTERN = /\/a\/([^/?#\s]+)\/?(?:[?#].*)?$/u;
const BARE_PATTERN = /^[A-Za-z0-9._~-]+$/u;

/** The token on a scanned label, or null when it is not a label at all. */
export function labelToken(scanned: string): string | null {
  const text = scanned.trim();
  const linked = LINK_PATTERN.exec(text)?.[1];
  const token = linked ?? (BARE_PATTERN.test(text) ? text : null);
  if (token === null || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  return token;
}

const SIGNED_PATTERN = /^v\d+\.([^.]+)\.[^.]+$/u;

/**
 * The area code printed inside a signed label (`v1.<code>.<signature>`), so the
 * phone can name the area with no signal. Only for finding the area in today's
 * list: the server alone decides whether a label is genuine.
 */
export function labelAreaCode(token: string): string | null {
  return SIGNED_PATTERN.exec(token)?.[1] ?? null;
}
