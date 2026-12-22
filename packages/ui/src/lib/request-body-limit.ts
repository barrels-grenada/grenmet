// Bounds request bodies for apps on Cloudflare Workers (#2351). The OpenNext
// request converter reads the whole body of every non-GET request before the
// app's own checks run, so the cap has to sit in front of the OpenNext Worker.
// Use `withRequestBodyLimit` in a Worker entry; `limitRequestBody` is the
// building block. Plain Fetch API only: no Workers or Node types.

/** Marker on the error the counting stream raises once the cap is passed. */
export class RequestBodyLimitError extends Error {
  readonly isRequestBodyLimitError = true;
  readonly limit: number;
  constructor(limit: number) {
    super("Request body is too large");
    this.limit = limit;
    this.name = "RequestBodyLimitError";
  }
}

const BODYLESS_METHODS = new Set(["GET", "HEAD"]);
const MAX_CAUSE_DEPTH = 5;
const DIGITS = /^\d+$/u;

/** True for the limit error, or an error that wraps it as its `cause`. */
export function isRequestBodyLimitError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current instanceof RequestBodyLimitError) return true;
    if (
      typeof current === "object" &&
      current !== null &&
      (current as { isRequestBodyLimitError?: unknown })
        .isRequestBodyLimitError === true
    ) {
      return true;
    }
    if (typeof current !== "object" || current === null) return false;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The 413 answer: short plain text, never cached. */
export function bodyTooLargeResponse(): Response {
  return new Response("Request body is too large.\n", {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
    },
    status: 413,
  });
}

function declaredLength(request: Request): number | null {
  const raw = request.headers.get("content-length");
  if (raw === null || !DIGITS.test(raw.trim())) return null;
  return Number(raw.trim());
}

/**
 * Returns the request to hand on (its body counted when it has one), or a 413
 * `response` when the declared length is already over the cap. Nothing is read
 * on the declared path.
 */
export function limitRequestBody(
  request: Request,
  maxBytes: number
): { request: Request } | { response: Response } {
  if (BODYLESS_METHODS.has(request.method.toUpperCase()) || !request.body) {
    return { request };
  }
  const declared = declaredLength(request);
  if (declared !== null && declared > maxBytes) {
    // Stop the upload instead of leaving the body to be read.
    request.body.cancel().catch(() => undefined);
    return { response: bodyTooLargeResponse() };
  }

  let seen = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        controller.error(new RequestBodyLimitError(maxBytes));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  // The pipe cancels the source as soon as the counter errors.
  const counted = request.body.pipeThrough(counter);
  const init: RequestInit & { duplex: "half"; cf?: unknown } = {
    body: counted,
    duplex: "half",
  };
  const cf = (request as { cf?: unknown }).cf;
  if (cf !== undefined) init.cf = cf;
  return { request: new Request(request, init) };
}

type Handler<Env, Ctx> = (
  request: Request,
  env: Env,
  ctx: Ctx
) => Response | Promise<Response>;

/**
 * Wraps a Worker `fetch` handler. Over-cap requests, declared or streamed,
 * answer 413; any other error is rethrown unchanged.
 */
export function withRequestBodyLimit<Env, Ctx>(
  handler: Handler<Env, Ctx>,
  maxBytes: number
): Handler<Env, Ctx> {
  return async (request, env, ctx) => {
    const limited = limitRequestBody(request, maxBytes);
    if ("response" in limited) return limited.response;
    try {
      return await handler(limited.request, env, ctx);
    } catch (error) {
      if (isRequestBodyLimitError(error)) return bodyTooLargeResponse();
      throw error;
    }
  };
}
