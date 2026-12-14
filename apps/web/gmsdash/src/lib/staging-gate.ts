/**
 * The staging password gate for the GMS Dashboard Worker (#3638).
 *
 * Every other staging web host sits behind Traefik's basic auth with the realm
 * "GrenMet staging" (STAGING_BASIC_AUTH_USERS, docker-compose.deploy.yml). The
 * Worker has no Traefik in front of it, so `staging-worker.mjs` (the staging
 * environment's entry point only) applies the same gate here, to every path.
 * The credential is the Worker secret STAGING_BASIC_AUTH ("user:password", the
 * same value as the GitHub secret of that name). It is never in the repository.
 *
 * Fail closed: with the secret unset every request is refused (503), so a
 * missing secret can never leave staging open.
 */
export const STAGING_REALM = "GrenMet staging";
export const STAGING_ROBOTS_TAG = "noindex, nofollow";

const BASIC_PREFIX = /^basic\s+/iu;
const encoder = new TextEncoder();

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(value))
  );
}

/** Constant-time string comparison: both sides are hashed to equal length first. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([digest(a), digest(b)]);
  // SHA-256 digests are always 32 bytes; sum the byte differences, no early exit.
  let diff = Math.abs(left.length - right.length);
  for (let i = 0; i < left.length; i += 1) {
    diff += Math.abs((left[i] ?? 0) - (right[i] ?? 0));
  }
  return diff === 0;
}

function decodeBasic(header: string | null): string | null {
  if (!(header && BASIC_PREFIX.test(header))) return null;
  try {
    const bytes = Uint8Array.from(
      atob(header.replace(BASIC_PREFIX, "").trim()),
      (c) => c.charCodeAt(0)
    );
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Adds the staging-only headers to a response, copying it (asset responses are immutable). */
export function withStagingHeaders(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set("X-Robots-Tag", STAGING_ROBOTS_TAG);
  return copy;
}

/**
 * Null when the request may proceed; otherwise the response to send instead
 * (401 with the browser prompt, or 503 when the secret is not configured).
 */
export async function stagingGate(
  request: Request,
  credential: string | undefined
): Promise<Response | null> {
  if (!credential?.includes(":")) {
    return withStagingHeaders(
      new Response("Staging gate not configured", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      })
    );
  }
  const given = decodeBasic(request.headers.get("authorization"));
  if (given !== null && (await safeEqual(given, credential))) return null;
  return withStagingHeaders(
    new Response("401 Unauthorized", {
      status: 401,
      headers: {
        "WWW-Authenticate": `Basic realm="${STAGING_REALM}"`,
        "Cache-Control": "no-store",
        "Content-Type": "text/plain",
      },
    })
  );
}
