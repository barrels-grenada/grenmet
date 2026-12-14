// Cloudflare Pages "advanced mode" worker for a STAGING phone app. The build
// step `pwa-kit-staging-gate` copies this file to `out/_worker.js`, so it
// answers every request before the static files do. It is the same browser
// gate as Traefik's on the other staging hosts: basic auth, realm
// "GrenMet staging", and `X-Robots-Tag: noindex, nofollow`.
//
// Credentials come from the Pages project's `STAGING_BASIC_AUTH` encrypted
// variable: one `user:password` entry, or several separated by commas. Nothing
// is committed. When the variable is unset the gate fails closed (503), never
// open. No imports: Pages bundles this file as it is.

const REALM = 'Basic realm="GrenMet staging", charset="UTF-8"';
const NOINDEX = "noindex, nofollow";
const BASIC_HEADER = /^Basic\s+([A-Za-z0-9+/=]+)$/u;

/** Entries of `user:password` from the variable. A password may not hold a comma. */
export function parseCredentials(value) {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.includes(":") && !entry.startsWith(":"));
}

async function digest(text) {
  const bytes = new TextEncoder().encode(text);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

/** Compares two strings through fixed-length digests, without stopping at the first difference. */
async function sameText(a, b) {
  const [left, right] = await Promise.all([digest(a), digest(b)]);
  let differences = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      differences += 1;
    }
  }
  return differences === 0;
}

/** The `user:password` text of a Basic Authorization header, or null. */
export function basicCredentials(header) {
  const match = BASIC_HEADER.exec(header ?? "");
  if (match === null) {
    return null;
  }
  try {
    const bytes = Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function refusal(status, body, extra = {}) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Robots-Tag": NOINDEX,
      ...extra,
    },
  });
}

export async function handle(request, env) {
  const allowed = parseCredentials(env.STAGING_BASIC_AUTH);
  if (allowed.length === 0) {
    return refusal(503, "The staging gate has no credentials configured.");
  }
  const given = basicCredentials(request.headers.get("Authorization"));
  let ok = false;
  if (given !== null) {
    for (const entry of allowed) {
      // No early exit: every entry is compared.
      ok = (await sameText(given, entry)) || ok;
    }
  }
  if (!ok) {
    return refusal(401, "Authentication required.", {
      "WWW-Authenticate": REALM,
    });
  }
  const response = await env.ASSETS.fetch(request);
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", NOINDEX);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

export default { fetch: handle };
