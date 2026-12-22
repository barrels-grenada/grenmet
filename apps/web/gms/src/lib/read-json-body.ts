import { isSameOrigin } from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";

/**
 * Bounds and validates request bodies on this app's own API routes. FastAPI
 * owns the bot check and rate limits but runs only after a route here has read
 * the body, so each route reads it through `readJsonBody`.
 *
 * Note: `apps/web/cap` (`readLimitedBody`) and `apps/web/ops` (`readCapped`)
 * hold similar readers. Consolidating the three is a follow-up.
 */

/**
 * Largest body a gms route accepts unless it asks for more. The largest real
 * body is a web-push subscription: an endpoint of at most 2048 characters plus
 * two short keys, well under 1 KB.
 */
export const DEFAULT_MAX_JSON_BYTES = 16 * 1024;

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; response: NextResponse };

function refuse(error: string, status: number) {
  return {
    ok: false,
    response: NextResponse.json({ error }, { status }),
  } as const;
}

/**
 * Reads a JSON body up to `limit` bytes. Refuses a content type other than
 * `application/json` (415), a declared length over the limit (413), and a
 * streamed body that passes the limit while being read (413). Malformed JSON
 * yields `body: null`, so the handler's own validation answers as before.
 */
export async function readJsonBody(
  request: Request,
  limit: number = DEFAULT_MAX_JSON_BYTES
): Promise<JsonBodyResult> {
  const contentType = request.headers.get("content-type") ?? "";
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return refuse("Unsupported content type.", 415);
  }
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) {
    return refuse("Request body too large.", 413);
  }
  const reader = request.body?.getReader();
  if (!reader) {
    return { ok: true, body: null };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return refuse("Request body too large.", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: true, body: null };
  }
}

/**
 * A write must come from this site's own pages. Null when it does, else the 403
 * to return. Same check and answer as the other apps (`isSameOrigin`).
 */
export function rejectCrossOrigin(request: Request): NextResponse | null {
  return isSameOrigin(request.headers)
    ? null
    : new NextResponse("Forbidden", { status: 403 });
}
