// @vitest-environment node
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { fetchAerodromeWeather } from "./aerodrome-weather";
import { fetchPublicTides } from "./almanac";
import { fetchClimateDaily } from "./climate-daily";
import { fetchClimateIndices } from "./climate-indices";
import { fetchEarthquakes } from "./hazard-feeds";
import { fetchPublishedProducts } from "./products";
import { fetchSatelliteLatest } from "./satellite";

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "https://api.example.test", AUTH_API_V1_STR: "/api/v1" },
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

interface Answer {
  error?: string;
  status?: number;
}

interface Runtime {
  dispatchFetch: (
    url: string,
    init: { body: string; method: string }
  ) => Promise<{ json: () => Promise<unknown> }>;
  dispose: () => Promise<void>;
}

interface Miniflare {
  convertV4MiniflareOptions: (
    options: Record<string, unknown>
  ) => Record<string, unknown>;
  Miniflare: new (options: Record<string, unknown>) => Runtime;
  Response: typeof Response;
}

const SCRIPT = [
  "export default {",
  "  async fetch(request) {",
  "    const { url, init } = await request.json();",
  "    try {",
  "      const response = await fetch(url, init);",
  "      return Response.json({ status: response.status });",
  "    } catch (error) {",
  "      return Response.json({ error: String(error) });",
  "    }",
  "  },",
  "};",
].join("\n");

const fromWrangler = createRequire(
  createRequire(import.meta.url).resolve("wrangler/package.json")
);
const initialUrl = "https://api.example.test/";
const redirectUrl = "https://elsewhere.example.test/";
const requests: string[] = [];
let runtime: Runtime | undefined;

beforeAll(() => {
  const workers = fromWrangler("miniflare") as Miniflare;
  runtime = new workers.Miniflare(
    workers.convertV4MiniflareOptions({
      // Match the compatibility date and flags in the GMS Worker configuration.
      compatibilityDate: "2026-11-01",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      modules: true,
      outboundService: ({ url }: Request) => {
        requests.push(url);
        return url === redirectUrl
          ? new workers.Response(null, { status: 200 })
          : new workers.Response(null, {
              headers: { location: redirectUrl },
              status: 307,
            });
      },
      script: SCRIPT,
    })
  );
});

afterEach(() => {
  requests.length = 0;
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await runtime?.dispose();
});

async function readInWorkers(url: string, init: object): Promise<Answer> {
  if (!runtime) throw new Error("The Workers runtime did not start");
  const answer = await runtime.dispatchFetch("http://worker.test/", {
    body: JSON.stringify({ init, url }),
    method: "POST",
  });
  return (await answer.json()) as Answer;
}

it("rejects unsupported redirect mode before the Worker contacts the origin", async () => {
  const answer = await readInWorkers(initialUrl, { redirect: "error" });
  expect(answer.error).toContain("redirect");
  expect(requests).toEqual([]);
});

it.each([
  { name: "products", read: fetchPublishedProducts },
  { name: "aerodrome weather", read: fetchAerodromeWeather },
  { name: "tides", read: () => fetchPublicTides("2026-12-26", "2026-12-27") },
  { name: "daily climate", read: fetchClimateDaily },
  { name: "climate indices", read: () => fetchClimateIndices(2026) },
  { name: "hazard feeds", read: fetchEarthquakes },
  { name: "satellite", read: fetchSatelliteLatest },
])(
  "sends $name reads on Workers without following redirects",
  async ({ read }) => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(null, { status: 503 }))
    );
    vi.stubGlobal("fetch", fetcher);
    await read();
    vi.unstubAllGlobals();

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0] ?? [];
    const { headers, signal, ...init } = options ?? {};
    expect(signal).toBeDefined();
    expect(init.credentials).toBe("omit");
    expect(
      await readInWorkers(String(url), {
        ...init,
        headers: [...new Headers(headers)],
      })
    ).toEqual({ status: 307 });
    expect(requests).toEqual([String(url)]);
  }
);
