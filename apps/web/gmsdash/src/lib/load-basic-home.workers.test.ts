// @vitest-environment node
import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { loadBasicHome } from "./load-basic-home";

// GMS Pro runs on Cloudflare Workers, whose fetch refuses some options that Node
// accepts, before anything is sent. So the options go through that runtime here.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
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

const SCRIPT = `export default {
  async fetch(request) {
    const { url, init } = await request.json();
    try {
      const response = await fetch(url, init);
      return Response.json({ status: response.status });
    } catch (error) {
      return Response.json({ error: String(error) });
    }
  },
};`;

// Wrangler brings the runtime; it is not a dependency of its own here.
const fromWrangler = createRequire(
  createRequire(import.meta.url).resolve("wrangler/package.json")
);
let runtime: Runtime | undefined;

beforeAll(() => {
  const workers = fromWrangler("miniflare") as Miniflare;
  runtime = new workers.Miniflare(
    workers.convertV4MiniflareOptions({
      compatibilityDate: "2026-11-01",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      modules: true,
      outboundService: () =>
        new workers.Response(null, {
          headers: { location: "https://elsewhere.example.test/" },
          status: 307,
        }),
      script: SCRIPT,
    })
  );
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await runtime?.dispose();
});

async function inWorkers(url: string, init: object): Promise<Answer> {
  if (!runtime) throw new Error("The Workers runtime did not start");
  const answer = await runtime.dispatchFetch("http://worker.test/", {
    body: JSON.stringify({ init, url }),
    method: "POST",
  });
  return (await answer.json()) as Answer;
}

it("sends both weather reads on Workers and follows no redirect", async () => {
  const ask = vi.fn<typeof fetch>(async () => Response.json({}));
  vi.stubGlobal("fetch", ask);
  await loadBasicHome();
  vi.unstubAllGlobals();
  expect(ask).toHaveBeenCalledTimes(2);
  for (const [url, options] of ask.mock.calls) {
    const { signal, headers, ...init } = options ?? {};
    expect(signal).toBeDefined();
    const sent = { ...init, headers: [...new Headers(headers)] };
    expect(await inWorkers(String(url), sent)).toEqual({ status: 307 });
    // The runtime does tell: this option fails before anything is sent.
    const refused = await inWorkers(String(url), {
      ...sent,
      redirect: "error",
    });
    expect(refused.error).toContain("redirect");
  }
});
