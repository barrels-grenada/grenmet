import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { getArchive, getImagesByDateAndSynoptic } from "@/db/wxwatch/queries";
import { GET } from "./route";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "https://api.example.test",
  getAuthApiPrefix: () => "/api/v1",
  getSessionCookieName: () => "session",
}));
vi.mock("@/lib/server-session", () => ({
  readSessionCookie: () => Promise.resolve("fixture-weather-session"),
}));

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

const loadWranglerDependency = createRequire(
  createRequire(import.meta.url).resolve("wrangler/package.json")
);
const redirectUrl = "https://elsewhere.example.test/";
const requests: { url: string; withSession: boolean }[] = [];
let runtime: Runtime | undefined;

beforeAll(() => {
  const workers = loadWranglerDependency("miniflare") as Miniflare;
  runtime = new workers.Miniflare(
    workers.convertV4MiniflareOptions({
      // Match the date and flags used by the GMS Admin Worker.
      compatibilityDate: "2026-11-01",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      modules: true,
      outboundService: ({ headers, url }: Request) => {
        requests.push({ url, withSession: headers.has("cookie") });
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

async function readInWorkers(url: string, init: RequestInit): Promise<Answer> {
  if (!runtime) throw new Error("The Workers runtime did not start");
  const { headers, signal: _signal, ...options } = init;
  const response = await runtime.dispatchFetch("http://worker.test/", {
    body: JSON.stringify({
      init: { ...options, headers: [...new Headers(headers)] },
      url,
    }),
    method: "POST",
  });
  return (await response.json()) as Answer;
}

it("uses the original API URLs for readiness and signed-in weather reads on Workers", async () => {
  const fixtures = new Map<string, () => Response>([
    ["/api/v1/wxwatch/ready", () => new Response(null, { status: 204 })],
    [
      "/api/v1/wxproducts/public/products",
      () => Response.json({ products: [] }),
    ],
    ["/api/v1/utils/ready/", () => Response.json({ status: "ready" })],
    ["/api/v1/wxwatch/metadata", () => Response.json({ groups: [] })],
    [
      "/api/v1/wxwatch/archive",
      () => Response.json({ items: [], has_more: false, offset: 0 }),
    ],
  ]);
  const fetcher = vi.fn<typeof fetch>((input) => {
    const fixture = fixtures.get(new URL(String(input)).pathname);
    if (!fixture) throw new Error("Unexpected fixture URL");
    return Promise.resolve(fixture());
  });
  vi.stubGlobal("fetch", fetcher);
  expect((await GET()).status).toBe(200);
  expect(await getImagesByDateAndSynoptic(new Date("2026-12-26"))).toEqual([]);
  expect((await getArchive(new URLSearchParams())).items).toEqual([]);
  vi.unstubAllGlobals();

  expect(fetcher).toHaveBeenCalledTimes(5);
  const answers: Answer[] = [];
  for (const [url, init] of fetcher.mock.calls) {
    expect(init?.signal).toBeDefined();
    answers.push(await readInWorkers(String(url), init ?? {}));
  }
  expect(answers).toEqual([
    { status: 307 },
    { status: 307 },
    { status: 307 },
    { status: 307 },
    { status: 307 },
  ]);
  expect(new Set(requests.map(({ url }) => new URL(url).origin))).toEqual(
    new Set(["https://api.example.test"])
  );
  expect(
    requests.map(({ url, withSession }) => [new URL(url).pathname, withSession])
  ).toEqual([
    ["/api/v1/wxwatch/ready", false],
    ["/api/v1/wxproducts/public/products", false],
    ["/api/v1/utils/ready/", false],
    ["/api/v1/wxwatch/metadata", true],
    ["/api/v1/wxwatch/archive", true],
  ]);
});
