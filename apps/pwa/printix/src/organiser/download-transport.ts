// The transport for the scan list download. The list streams from the server in
// batches for up to ten minutes, so a fixed limit on the whole request would cut a
// big list that is still arriving. This gives up only when no bytes arrive for a
// while, with a hard ceiling that is no higher than the server's own.

import type { ticketingExportOrgScans } from "@barrelsgd/api-client";

type Transport = NonNullable<
  Parameters<typeof ticketingExportOrgScans>[0]["transport"]
>;
type ResolvedRequest = Parameters<Transport>[0];
type TransportResult = Awaited<ReturnType<Transport>>;

/** Give up when nothing has arrived for this long. */
export const DOWNLOAD_IDLE_MS = 30_000;
/**
 * The wait for the response headers. The server counts the scans first, under a 60 s
 * database limit, before it sends anything: 60 s plus a margin.
 */
export const DOWNLOAD_HEADERS_MS = 90_000;
/** The server stops an export after 600 s (EXPORT_MAX_SECONDS); never wait longer. */
export const DOWNLOAD_CEILING_MS = 600_000;

/** The download ran out of time, as opposed to the connection failing. */
export function downloadTimedOut(): Error {
  const error = new Error("The scan list download timed out.");
  error.name = "DownloadTimeoutError";
  return error;
}

/** Reads a body, calling `onChunk` for every piece that arrives. */
async function readText(
  response: Response,
  onChunk: () => void
): Promise<string> {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    onChunk();
    text += decoder.decode(value, { stream: true });
  }
}

export async function idleTimeoutTransport(
  request: ResolvedRequest,
  limits: { headersMs: number; idleMs: number; ceilingMs: number } = {
    headersMs: DOWNLOAD_HEADERS_MS,
    idleMs: DOWNLOAD_IDLE_MS,
    ceilingMs: DOWNLOAD_CEILING_MS,
  }
): Promise<TransportResult> {
  const controller = new AbortController();
  let timedOut = false;
  const stop = () => {
    timedOut = true;
    controller.abort(downloadTimedOut());
  };
  // Until the headers arrive the wait has its own, longer limit.
  let idle = setTimeout(stop, limits.headersMs);
  const ceiling = setTimeout(stop, limits.ceilingMs);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(stop, limits.idleMs);
  };
  const outer = request.signal;
  const relay = () => controller.abort(outer?.reason);
  if (outer?.aborted) {
    relay();
  } else {
    outer?.addEventListener("abort", relay, { once: true });
  }
  try {
    const init: RequestInit = {
      ...request.options,
      method: request.method,
      headers: request.headers,
      body: request.body as BodyInit | undefined,
      signal: controller.signal,
    };
    if (request.credentials) {
      init.credentials = request.credentials;
    }
    const nativeRequest = new Request(request.url, init);
    const response = await fetch(nativeRequest);
    touch();
    const text = await readText(response, touch);
    // The body is already read (that is how silence is detected), so hand the
    // client a Response over the same text and let it decode by content type.
    const nullBody = [101, 204, 205, 304].includes(response.status);
    return {
      webResponse: new Response(nullBody || text === "" ? null : text, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
      request: nativeRequest,
      response,
    };
  } catch (error) {
    throw timedOut ? downloadTimedOut() : error;
  } finally {
    outer?.removeEventListener("abort", relay);
    clearTimeout(idle);
    clearTimeout(ceiling);
  }
}
