import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { getSession } from "@/lib/session";
import { GET } from "./route";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));

const DOC_ID = "44444444-4444-4444-8444-444444444444";
const API = `http://localhost:8000/api/v1/hr/documents/${DOC_ID}/download`;
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "GAA",
  scope: "SELF" as const,
};

const server = setupServer();
let seen: Request[] = [];
let reply: () => Response = () =>
  Response.redirect("https://files.example.test/signed?x=1", 307);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(API, ({ request }) => {
      seen.push(request);
      return reply();
    })
  );
  vi.mocked(getSession).mockResolvedValue({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  });
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});
afterEach(() => {
  server.resetHandlers();
  seen = [];
  reply = () => Response.redirect("https://files.example.test/signed?x=1", 307);
});
afterAll(() => server.close());

function call(orgSlug: string, documentId: string) {
  return GET(
    new NextRequest(
      `http://localhost/${orgSlug}/me/documents/${documentId}/download`
    ),
    {
      params: Promise.resolve({ orgSlug, documentId }),
    }
  );
}

describe("document download route", () => {
  it("redirects to the storage link the API chose, with the bearer token", async () => {
    const response = await call("gaa", DOC_ID);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://files.example.test/signed?x=1"
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
  });

  it("answers 401 when signed out, without calling the API", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect((await call("gaa", DOC_ID)).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it("answers 404 for a slug outside the person's organisations", async () => {
    expect((await call("other", DOC_ID)).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it("answers 404 for an id that is not a UUID", async () => {
    expect((await call("gaa", "../x")).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it("answers 404 when the API refuses, and 503 when storage is off", async () => {
    reply = () => HttpResponse.json({ detail: "No" }, { status: 403 });
    expect((await call("gaa", DOC_ID)).status).toBe(404);
    reply = () => HttpResponse.json({ detail: "Off" }, { status: 503 });
    expect((await call("gaa", DOC_ID)).status).toBe(503);
  });

  it("answers 401 for an expired token and 503 for a server error, not 404", async () => {
    reply = () => HttpResponse.json({ detail: "Expired" }, { status: 401 });
    expect((await call("gaa", DOC_ID)).status).toBe(401);
    reply = () => HttpResponse.json({ detail: "Boom" }, { status: 500 });
    expect((await call("gaa", DOC_ID)).status).toBe(503);
  });

  it("does not follow a relative or non-https Location", async () => {
    reply = () =>
      new Response(null, { status: 307, headers: { location: "/elsewhere" } });
    expect((await call("gaa", DOC_ID)).status).toBe(503);
    reply = () => Response.redirect("http://files.example.test/x", 307);
    expect((await call("gaa", DOC_ID)).status).toBe(503);
  });

  it("gives the API call a deadline and answers 503 no-store when it times out", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    try {
      const response = await call("gaa", DOC_ID);
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ detail: "Download unavailable" });
      const init = fetchSpy.mock.calls[0]?.[1];
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
