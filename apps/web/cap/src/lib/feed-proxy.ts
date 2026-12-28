import "server-only";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";

// The machine feeds are served from this host so aggregators and the WMO Alert
// Hub have one stable address, and so the edge can cache them. This only
// forwards the API's answer: no rules and no rewriting of alert content.

const FEED_TIMEOUT_MS = 8000;

const MAX_AGE = /\bmax-age=(\d+)/u;

/**
 * The API decides how long a feed may be kept (src/cap/edge_cache.py), counted from its own
 * answer. The time since `asked` comes off, in whole seconds rounded up, so a slow answer is
 * not kept for longer. `Age` goes along for a copy that is already old. With nothing left
 * the answer is not kept. `asked` is from `performance.now()`, which never goes back.
 */
function keptAsTheApiSays(
  upstream: Response,
  asked: number
): Record<string, string> {
  const rule = upstream.headers.get("cache-control") ?? "";
  const age = upstream.headers.get("age");
  const spent = Math.ceil((performance.now() - asked) / 1000);
  const left = Number(MAX_AGE.exec(rule)?.[1] ?? 0) - spent;
  if (left <= Number(age ?? 0)) return { "Cache-Control": "no-store" };
  return {
    "Cache-Control": rule.replace(MAX_AGE, `max-age=${left}`),
    ...(age ? { Age: age } : {}),
  };
}

export async function proxyFeed(
  path: string,
  contentType: string
): Promise<Response> {
  const asked = performance.now();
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
    const body = await upstream.text();
    return new Response(body, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        ...keptAsTheApiSays(upstream, asked),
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
