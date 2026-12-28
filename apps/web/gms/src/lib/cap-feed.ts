import "server-only";
import { env } from "@/lib/env";
import { reportReadError } from "@/lib/report-read-error";

const MAX_AGE = /\bmax-age=(\d+)/u;

/**
 * The API decides how long a feed may be kept (src/cap/edge_cache.py), counted from its own
 * answer. The time since `asked` comes off, in whole seconds rounded up, so a slow answer is
 * not kept for longer. `Age` goes along for a copy that is already old. With nothing left, or
 * after an error, the answer is not kept. `asked` is from `performance.now()`, which never
 * goes back.
 */
function keptAsTheApiSays(
  upstream: Response,
  asked: number
): Record<string, string> {
  const rule = upstream.headers.get("cache-control") ?? "";
  const age = upstream.headers.get("age");
  const spent = Math.ceil((performance.now() - asked) / 1000);
  const left = Number(MAX_AGE.exec(rule)?.[1] ?? 0) - spent;
  if (!upstream.ok || left <= Number(age ?? 0))
    return { "Cache-Control": "no-store" };
  return {
    "Cache-Control": rule.replace(MAX_AGE, `max-age=${left}`),
    ...(age ? { Age: age } : {}),
  };
}

/**
 * Read-only proxy of a public CAP feed from FastAPI, so the feeds are served
 * from this site's own domain (CAP_API_URL may be an internal address). No
 * logic: status and body pass through; an unreachable API is a 503, never an
 * empty feed.
 */
export async function proxyCapFeed(
  path: "/api/cap/rss.xml" | "/api/cap/alerts.geojson",
  contentType: string
): Promise<Response> {
  const asked = performance.now();
  try {
    const upstream = await fetch(new URL(path, env.CAP_API_URL), {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? contentType,
        ...keptAsTheApiSays(upstream, asked),
      },
    });
  } catch (error) {
    reportReadError(error, "gms-cap-feed");
    return new Response("CAP feed unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
}
