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

export function largeFormBodyLimit(request: Request): number | undefined {
  if (request.method !== "POST") return undefined;
  const { pathname } = new URL(request.url);
  if (CHECK_SAVE.test(pathname)) return CHECK_BODY_BYTES;
  if (FINISH.test(pathname)) return FINISH_BODY_BYTES;
  if (REPORT.test(pathname)) return REPORT_BODY_BYTES;
  return undefined;
}
