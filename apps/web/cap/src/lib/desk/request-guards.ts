/** Largest body the desk proxy forwards. A CAP alert is a few kilobytes. */
export const MAX_BODY_BYTES = 1_000_000;

// The shared rule: a change must come from this host's own pages.
export { isSameOrigin } from "@barrelsgd/auth/server";

export class BodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
    this.name = "BodyTooLargeError";
  }
}

/**
 * Reads a request body up to `limit` bytes. Refuses early on Content-Length and
 * again while reading, because a client may lie about or omit the length.
 */
export async function readLimitedBody(
  request: Request,
  limit: number = MAX_BODY_BYTES
): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    throw new BodyTooLargeError();
  }
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
