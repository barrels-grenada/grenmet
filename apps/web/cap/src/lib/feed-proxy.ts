import "server-only";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";

// The machine feeds are served from this host so aggregators and the WMO Alert
// Hub have one stable address, and so the edge can cache them. This only
// forwards the API's answer: no rules and no rewriting of alert content.

const FEED_TIMEOUT_MS = 8000;

/**
 * The API decides how long a feed may be kept: it knows when the first warning in it
 * ends (src/cap/edge_cache.py). `Age` goes along, so a copy that is already old is not
 * taken for a new one.
 */
function keptAsTheApiSays(upstream: Response): Record<string, string> {
  const age = upstream.headers.get("age");
  return {
    "Cache-Control": upstream.headers.get("cache-control") ?? "no-store",
    ...(age ? { Age: age } : {}),
  };
}

export async function proxyFeed(
  path: string,
  contentType: string
): Promise<Response> {
  try {
    const upstream = await fetch(`${env.CAP_API_URL}${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (upstream.status === 404) {
      return new Response("Not found", {
        // A warning published a moment later must open at once.
        headers: { "Cache-Control": "no-store" },
        status: 404,
      });
    }
    if (!upstream.ok) {
      throw new Error(`${path} responded ${upstream.status}`);
    }
    return new Response(await upstream.text(), {
      headers: {
        "Access-Control-Allow-Origin": "*",
        ...keptAsTheApiSays(upstream),
        "Content-Type": contentType,
      },
    });
  } catch (error) {
    reportError(error, "cap-feed-proxy");
    return new Response("Alert feed temporarily unavailable", {
      headers: { "Cache-Control": "no-store", "Retry-After": "30" },
      status: 503,
    });
  }
}
