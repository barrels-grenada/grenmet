/**
 * A route segment as text, or null when it is a malformed percent sequence.
 * Next may or may not have decoded the segment already; decoding again is
 * harmless for ids and codes (none contain a percent sign), and a malformed
 * `%` must become a 404, not a thrown error.
 */
export function decodeParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** A four-digit year from `?year=`, or null for blank, zero, text or out of range. */
export function parseYearParam(raw: string | undefined): number | null {
  if (raw?.length !== 4) {
    return null;
  }
  const year = Number(raw);
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}
