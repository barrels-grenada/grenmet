/** `MAX_BODY_BYTES` (64 KB, src/lib/inputs.ts) plus 1 KB; a test keeps them in step. */
export const PROXY_BODY_LIMIT_BYTES = 65 * 1024;

// A URL-encoded character can take 12 bytes. Allow 64 bytes per check row
// for field names and separators, and 1 KiB for the other form fields.
const ENCODED_CHAR = 12;
const FORM_FIELDS = 1024;
const CHECK_BODY_BYTES =
  200 * ((120 + 160 + 120 + 500) * ENCODED_CHAR + 64) + FORM_FIELDS;

// Up to 3,000 answer keys of 100 characters, with encoded quotes and commas.
const FINISH_BODY_BYTES =
  3000 * (100 * ENCODED_CHAR + 9) + 120 * ENCODED_CHAR + FORM_FIELDS;

const CHECK_SAVE =
  /^\/api\/org\/[A-Za-z0-9-]{1,100}\/tenancies\/[A-Za-z0-9_-]{1,100}\/check-save$/u;
const FINISH =
  /^\/api\/org\/[A-Za-z0-9-]{1,100}\/inspections\/[A-Za-z0-9_-]{1,100}\/finish$/u;

// Two report texts and the place, each at the maximum Unicode length.
const REPORT_BODY_BYTES = (5000 + 5000 + 120) * ENCODED_CHAR + FORM_FIELDS;
const REPORT = /^\/api\/org\/[A-Za-z0-9-]{1,100}\/security\/register\/report$/u;

// 15 published check points, each with a 2,000-character remark, plus the
// overall note. Allow 256 bytes per point for keys, labels and separators.
const VEHICLE_CHECK_BODY_BYTES =
  15 * (2000 * ENCODED_CHAR + 256) + 2000 * ENCODED_CHAR + FORM_FIELDS;
// Up to 200 lines with 120-character areas and 160-character items.
// The text field allows 60,000 characters including spacing and separators.
const TEMPLATE_BODY_BYTES = (60_000 + 120) * ENCODED_CHAR + FORM_FIELDS;
const CONDITIONS_BODY_BYTES = (20_000 + 80) * ENCODED_CHAR + FORM_FIELDS;

const VEHICLE_CHECK =
  /^\/api\/org\/[A-Za-z0-9-]{1,100}\/vehicles\/[A-Za-z0-9_-]{1,100}\/check$/u;
const TEMPLATE =
  /^\/api\/org\/[A-Za-z0-9-]{1,100}\/tenancies\/register\/list$/u;
const CONDITIONS = /^\/api\/org\/[A-Za-z0-9-]{1,100}\/passes\/conditions$/u;

export function largeFormBodyLimit(request: Request): number | undefined {
  if (request.method !== "POST") return undefined;
  const { pathname } = new URL(request.url);
  if (CHECK_SAVE.test(pathname)) return CHECK_BODY_BYTES;
  if (FINISH.test(pathname)) return FINISH_BODY_BYTES;
  if (REPORT.test(pathname)) return REPORT_BODY_BYTES;
  if (VEHICLE_CHECK.test(pathname)) return VEHICLE_CHECK_BODY_BYTES;
  if (TEMPLATE.test(pathname)) return TEMPLATE_BODY_BYTES;
  if (CONDITIONS.test(pathname)) return CONDITIONS_BODY_BYTES;
  return undefined;
}
