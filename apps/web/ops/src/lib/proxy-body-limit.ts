/** `MAX_BODY_BYTES` (64 KB, src/lib/inputs.ts) plus 1 KB; a test keeps them in step. */
export const PROXY_BODY_LIMIT_BYTES = 65 * 1024;

// A URL-encoded character can take 12 bytes. Allow 1 KiB for the other form fields.
const ENCODED_CHAR = 12;
const FORM_FIELDS = 1024;

// Up to 3,000 answer keys of 100 characters, with encoded quotes and commas.
const FINISH_BODY_BYTES =
  3000 * (100 * ENCODED_CHAR + 9) + 120 * ENCODED_CHAR + FORM_FIELDS;

const FINISH =
  /^\/api\/org\/[A-Za-z0-9-]{1,100}\/inspections\/[A-Za-z0-9_-]{1,100}\/finish$/u;

export function largeFormBodyLimit(request: Request): number | undefined {
  if (request.method !== "POST") return undefined;
  const { pathname } = new URL(request.url);
  if (FINISH.test(pathname)) return FINISH_BODY_BYTES;
  return undefined;
}
