/**
 * Signed QR tokens checked on the phone with no network call (ADR-0076,
 * amendment 2). A token is `<prefix>.<code>.<tag>`; the tag is the first
 * `tagBytes` of HMAC-SHA256 over `<purpose>:<code>`, as unpadded URL-safe
 * base64. This mirrors `signed_token.tag` in the API (`src/utils`), so a token
 * the server made verifies here. The key is handed in by the host for one job;
 * it is never the application secret, and nothing here reads or sends it.
 * Web Crypto needs a secure (https) page.
 */
export interface ScanTokenFormat {
  readonly prefix: string;
  /** Domain separation: part of the signed message, so tags never cross uses. */
  readonly purpose: string;
  readonly tagBytes: number;
}

export type TokenCheck =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: "not-a-token" | "bad-tag" };

/** Matches `signed_token.MIN_TAG_BYTES` and the digest size in the API. */
export const MIN_TAG_BYTES = 8;
export const MAX_TAG_BYTES = 32;

function assertFormat(format: ScanTokenFormat): void {
  if (
    !Number.isInteger(format.tagBytes) ||
    format.tagBytes < MIN_TAG_BYTES ||
    format.tagBytes > MAX_TAG_BYTES
  ) {
    throw new RangeError(
      `tagBytes must be a whole number from ${MIN_TAG_BYTES} to ${MAX_TAG_BYTES}`
    );
  }
}

const encoder = new TextEncoder();
const TOKEN_PARTS = 3;
const PLUS = /\+/gu;
const SLASH = /\//gu;
const PADDING = /[=]+$/u;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(PLUS, "-")
    .replace(SLASH, "_")
    .replace(PADDING, "");
}

async function tagFor(
  format: ScanTokenFormat,
  key: CryptoKey,
  code: string,
  subtle: SubtleCrypto
): Promise<string> {
  const digest = await subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${format.purpose}:${code}`)
  );
  return base64Url(new Uint8Array(digest).slice(0, format.tagBytes));
}

function importKey(key: Uint8Array, subtle: SubtleCrypto): Promise<CryptoKey> {
  return subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

/** Same length and same bytes, without stopping at the first difference. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let mismatches = 0;
  for (let i = 0; i < a.length; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) {
      mismatches += 1;
    }
  }
  return mismatches === 0;
}

/** A verifier for one job's key; the key is imported once and reused. */
export function createTokenVerifier(
  format: ScanTokenFormat,
  key: Uint8Array,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): (value: string) => Promise<TokenCheck> {
  assertFormat(format);
  const imported = importKey(key, subtle);
  return async (value) => {
    const parts = value.trim().split(".");
    if (
      parts.length !== TOKEN_PARTS ||
      parts[0] !== format.prefix ||
      !parts[1] ||
      !parts[2]
    ) {
      return { ok: false, reason: "not-a-token" };
    }
    const expected = await tagFor(format, await imported, parts[1], subtle);
    return sameText(expected, parts[2])
      ? { ok: true, code: parts[1] }
      : { ok: false, reason: "bad-tag" };
  };
}

/** Makes a token. For tests and for hosts that print their own tickets. */
export async function signScanToken(
  format: ScanTokenFormat,
  key: Uint8Array,
  code: string,
  subtle: SubtleCrypto = globalThis.crypto.subtle
): Promise<string> {
  assertFormat(format);
  const tag = await tagFor(format, await importKey(key, subtle), code, subtle);
  return `${format.prefix}.${code}.${tag}`;
}
