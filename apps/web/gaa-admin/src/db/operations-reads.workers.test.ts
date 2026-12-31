import { createRequire } from "node:module";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { getJanitorialProblems } from "./janitorial/queries";
import {
  getRequisition,
  getRequisitions,
  getStoresAccessOrNull,
} from "./stores/queries";
import { getCurrentTimetable, getRunBoard } from "./transport/queries";

const session = vi.hoisted(() => ({
  cookie: vi.fn(),
  background: vi.fn(),
  exchange: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "https://api.example.test",
  getAuthApiPrefix: () => "/api/v1",
  getSessionCookieName: () => "session",
}));
vi.mock("@/lib/server-session", () => ({
  readSessionCookie: session.cookie,
  exchangeSessionForAccessToken: session.exchange,
  isBackgroundRender: session.background,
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
const requests: {
  url: string;
  withSession: boolean;
  withAccessToken: boolean;
  background: boolean;
}[] = [];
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
        requests.push({
          url,
          withSession: headers.has("cookie"),
          withAccessToken: headers.has("authorization"),
          background: headers.get("x-background-request") === "1",
        });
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

const openProblems = { limit: 200, status: "open" } as const;
const openRequisitions = { statuses: ["APPROVED", "PARTIALLY_DELIVERED"] };
const board = {
  day: "2026-12-26",
  checkedAt: "2026-12-26T12:00:00Z",
  runs: [],
  lostAssignments: [],
};
const fixtures = new Map<string, unknown>([
  ["/api/v1/janitorial/problems", []],
  ["/api/v1/stores/requisitions", { data: [], count: 0, page: 1, size: 200 }],
  ["/api/v1/transport/admin/runs", board],
]);

function fixtureResponse(input: RequestInfo | URL, status: number): Response {
  const fixture = fixtures.get(new URL(String(input)).pathname);
  if (fixture === undefined)
    throw new Error("Unexpected operations fixture URL");
  return Response.json(fixture, { status });
}

beforeEach(() => {
  session.cookie.mockReset().mockResolvedValue("fixture ops");
  session.exchange
    .mockReset()
    .mockResolvedValue({ access_token: "fixture-stores" });
  session.background.mockReset().mockResolvedValue(false);
});

it("stops operations reads at the configured API on Workers", async () => {
  const fetcher = vi.fn<typeof fetch>((input) =>
    Promise.resolve(fixtureResponse(input, 200))
  );
  vi.stubGlobal("fetch", fetcher);
  session.background.mockResolvedValueOnce(true);

  expect(await getJanitorialProblems(openProblems)).toEqual([]);
  expect(await getJanitorialProblems(openProblems)).toEqual([]);
  expect((await getRequisitions(openRequisitions)).data).toEqual([]);
  expect(await getRunBoard(null)).toEqual(board);
  expect(await getRunBoard("2026-12-26")).toEqual(board);
  vi.unstubAllGlobals();

  const origin = "https://api.example.test";
  const janitor = `${origin}/api/v1/janitorial/problems?limit=200&offset=0&status=open`;
  const stores = `${origin}/api/v1/stores/requisitions?size=200&status=APPROVED&status=PARTIALLY_DELIVERED`;
  const bus = `${origin}/api/v1/transport/admin/runs`;
  const originals = [janitor, janitor, stores, bus, `${bus}?day=2026-12-26`];
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(originals);

  const answers: Answer[] = [];
  for (const [url, init] of fetcher.mock.calls) {
    expect(init?.cache).toBe("no-store");
    expect(init?.signal).toBeDefined();
    const headers = new Headers(init?.headers);
    if (String(url) === stores) {
      expect(headers.get("authorization")).toBe("Bearer fixture-stores");
      expect(headers.has("cookie")).toBe(false);
    } else {
      expect(headers.get("cookie")).toBe("session=fixture%20ops");
      expect(headers.has("authorization")).toBe(false);
    }
    answers.push(await readInWorkers(String(url), init ?? {}));
  }
  expect(answers).toEqual(originals.map(() => ({ status: 307 })));
  expect(requests).toEqual(
    originals.map((url, index) => ({
      url,
      withSession: url !== stores,
      withAccessToken: url === stores,
      background: index === 0,
    }))
  );
});

it("refuses redirects with valid-looking operations data", async () => {
  const fetcher = vi.fn<typeof fetch>((input) =>
    Promise.resolve(fixtureResponse(input, 307))
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(getJanitorialProblems(openProblems)).rejects.toThrow(
    "Janitorial portal data unavailable"
  );
  await expect(getRequisitions(openRequisitions)).rejects.toThrow(
    "Stores data unavailable"
  );
  await expect(getRunBoard(null)).rejects.toThrow(
    "Bus portal data unavailable"
  );
});

it("retains the access and missing-item messages", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(getStoresAccessOrNull()).resolves.toBeNull();
  await expect(getRequisition("fixture-requisition")).resolves.toBeNull();
  await expect(getCurrentTimetable()).resolves.toBeNull();
});

it("checks sign-in before requesting any of the three portals", async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  session.cookie.mockResolvedValue(null);

  await expect(getJanitorialProblems(openProblems)).rejects.toThrow("Sign in");
  await expect(getRequisitions(openRequisitions)).rejects.toThrow("Sign in");
  await expect(getRunBoard(null)).rejects.toThrow("Sign in");
  expect(fetcher).not.toHaveBeenCalled();
  expect(session.exchange).not.toHaveBeenCalled();
});

it("uses the signed-in access token for the bearer-only Stores API", async () => {
  const access = {
    organisation_id: "fictional-organisation",
    department_id: "fictional-department",
    can_view: true,
    can_request: true,
    can_approve: false,
    can_manage: false,
  };
  const fetcher = vi.fn<typeof fetch>((_url, init) => {
    const requestHeaders = new Headers(init?.headers);
    return Promise.resolve(
      requestHeaders.get("authorization") === "Bearer fixture-stores"
        ? Response.json(access)
        : new Response(null, { status: 401 })
    );
  });
  vi.stubGlobal("fetch", fetcher);

  await expect(getStoresAccessOrNull()).resolves.toMatchObject(access);
  expect(session.exchange).toHaveBeenCalledExactlyOnceWith("fixture ops");
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, init] = fetcher.mock.calls[0] ?? [];
  expect(String(url)).toBe("https://api.example.test/api/v1/stores/access");
  expect(new Headers(init?.headers).has("cookie")).toBe(false);
});
