// Turborepo remote cache over R2 (ADR-0053, #2615). Implements the HTTP API the
// Turborepo CLI calls: HEAD/GET/PUT /v8/artifacts/:hash, POST /v8/artifacts/events
// (a no-op) and GET /v8/artifacts/status.
//
// Two bearer tokens, both Worker secrets: READ_TOKEN may GET and HEAD, WRITE_TOKEN
// may also PUT. Artifacts are stored under `<team>/<hash>`, where the team is the
// `teamId` or `slug` query parameter the CLI sends.

/** The part of an R2 bucket the Worker uses. */
export interface CacheBucket {
  get: (key: string) => Promise<CacheObject | null>;
  head: (key: string) => Promise<CacheObjectInfo | null>;
  put: (
    key: string,
    value: ReadableStream | ArrayBuffer,
    options?: { customMetadata?: Record<string, string> }
  ) => Promise<unknown>;
}

export interface CacheObjectInfo {
  customMetadata?: Record<string, string>;
  size: number;
}

export interface CacheObject extends CacheObjectInfo {
  body: ReadableStream;
}

export interface Env {
  CACHE: CacheBucket;
  READ_TOKEN?: string;
  WRITE_TOKEN?: string;
}

/** Largest artifact accepted (bytes). Turborepo task outputs are far smaller. */
export const MAX_ARTIFACT_BYTES = 200 * 1024 * 1024;

const ARTIFACT_PATH = /^\/v8\/artifacts\/([0-9a-f]{8,128})$/u;
const SCOPE = /^[\w-]{1,64}$/u;
const BEARER = /^Bearer (.+)$/u;
const ENCODER = new TextEncoder();

type Role = "read" | "write";

function json(
  body: unknown,
  status: number,
  headers?: Record<string, string>
): Response {
  return Response.json(body, { status, headers });
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", ENCODER.encode(value))
  );
}

/** Compares two secrets without leaking where they differ: hash both, then count the differing bytes (the digests, not the secrets, are compared). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([digest(a), digest(b)]);
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) {
    difference += left[i] === right[i] ? 0 : 1;
  }
  return difference === 0;
}

async function roleOf(request: Request, env: Env): Promise<Role | null> {
  const token = BEARER.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) {
    return null;
  }
  // Both comparisons always run; a token that is not configured never matches.
  const [isWrite, isRead] = await Promise.all([
    env.WRITE_TOKEN ? safeEqual(token, env.WRITE_TOKEN) : false,
    env.READ_TOKEN ? safeEqual(token, env.READ_TOKEN) : false,
  ]);
  if (isWrite) {
    return "write";
  }
  return isRead ? "read" : null;
}

function scopeOf(url: URL): string | null {
  const scope = url.searchParams.get("teamId") ?? url.searchParams.get("slug");
  return scope && SCOPE.test(scope) ? scope : null;
}

async function putArtifact(
  request: Request,
  env: Env,
  key: string
): Promise<Response> {
  const declared = request.headers.get("Content-Length");
  const length = declared === null ? Number.NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) {
    return json({ error: "Content-Length is required" }, 411);
  }
  if (length > MAX_ARTIFACT_BYTES) {
    return json({ error: "Artifact is too large" }, 413);
  }
  if (!request.body) {
    return json({ error: "Artifact body is required" }, 400);
  }
  const customMetadata: Record<string, string> = {};
  const tag = request.headers.get("x-artifact-tag");
  if (tag) {
    customMetadata.tag = tag.slice(0, 512);
  }
  await env.CACHE.put(key, request.body, { customMetadata });
  return json({ urls: [] }, 202);
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const isArtifact = ARTIFACT_PATH.exec(url.pathname);
  const isStatus = url.pathname === "/v8/artifacts/status";
  const isEvents = url.pathname === "/v8/artifacts/events";
  if (!(isArtifact || isStatus || isEvents)) {
    return json({ error: "Not found" }, 404);
  }

  const role = await roleOf(request, env);
  if (!role) {
    return json({ error: "Unauthorized" }, 401, {
      "WWW-Authenticate": "Bearer",
    });
  }

  if (isStatus) {
    return request.method === "GET"
      ? json({ status: "enabled" }, 200)
      : json({ error: "Method not allowed" }, 405, { Allow: "GET" });
  }
  if (isEvents) {
    // Usage events are accepted and dropped.
    return request.method === "POST"
      ? new Response(null, { status: 200 })
      : json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  }

  const hash = isArtifact?.[1];
  const scope = scopeOf(url);
  if (!(hash && scope)) {
    return json({ error: "A teamId or slug query parameter is required" }, 400);
  }
  const key = `${scope}/${hash}`;

  switch (request.method) {
    case "GET": {
      const object = await env.CACHE.get(key);
      if (!object) {
        return json({ error: "Artifact not found" }, 404);
      }
      return new Response(object.body, {
        status: 200,
        headers: artifactHeaders(object),
      });
    }
    case "HEAD": {
      const object = await env.CACHE.head(key);
      return object
        ? new Response(null, { status: 200, headers: artifactHeaders(object) })
        : new Response(null, { status: 404 });
    }
    case "PUT":
      if (role !== "write") {
        return json({ error: "This token cannot write" }, 403);
      }
      return putArtifact(request, env, key);
    default:
      return json({ error: "Method not allowed" }, 405, {
        Allow: "GET, HEAD, PUT",
      });
  }
}

function artifactHeaders(object: CacheObjectInfo): Headers {
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Length": String(object.size),
  });
  const tag = object.customMetadata?.tag;
  if (tag) {
    headers.set("x-artifact-tag", tag);
  }
  return headers;
}

export default {
  fetch: handle,
};
