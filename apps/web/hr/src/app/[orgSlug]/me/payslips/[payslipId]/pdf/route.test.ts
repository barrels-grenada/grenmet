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

const SLIP_ID = "44444444-4444-4444-8444-444444444444";
const API = `http://localhost:8000/api/v1/hr/payroll/payslips/${SLIP_ID}/pdf`;
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "GAA",
  scope: "SELF" as const,
};

const server = setupServer();
let seen: Request[] = [];
const OK = () =>
  new HttpResponse("%PDF-1.7 test", {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="payslip-2026-11-01.pdf"',
    },
  });
let reply: () => Response = OK;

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
  reply = OK;
});
afterAll(() => server.close());

function call(orgSlug: string, payslipId: string) {
  return GET(
    new NextRequest(`http://localhost/${orgSlug}/me/payslips/${payslipId}/pdf`),
    { params: Promise.resolve({ orgSlug, payslipId }) }
  );
}

describe("payslip PDF route", () => {
  it("streams the PDF privately with the bearer token", async () => {
    const response = await call("gaa", SLIP_ID);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain(
      "payslip-2026-11-01.pdf"
    );
    expect(await response.text()).toContain("%PDF");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
  });

  it("answers 401 when signed out, without calling the API", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect((await call("gaa", SLIP_ID)).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it("answers 404 for a foreign slug or a bad id, without calling the API", async () => {
    expect((await call("other", SLIP_ID)).status).toBe(404);
    expect((await call("gaa", "../x")).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it("maps refusals: 403 and 404 to 404, 429 to 429, errors to 503, 401 to 401", async () => {
    reply = () => HttpResponse.json({ detail: "No" }, { status: 403 });
    expect((await call("gaa", SLIP_ID)).status).toBe(404);
    reply = () => HttpResponse.json({ detail: "No" }, { status: 404 });
    expect((await call("gaa", SLIP_ID)).status).toBe(404);
    reply = () => HttpResponse.json({ detail: "Slow" }, { status: 429 });
    expect((await call("gaa", SLIP_ID)).status).toBe(429);
    reply = () => HttpResponse.json({ detail: "Boom" }, { status: 500 });
    expect((await call("gaa", SLIP_ID)).status).toBe(503);
    reply = () => HttpResponse.json({ detail: "Expired" }, { status: 401 });
    expect((await call("gaa", SLIP_ID)).status).toBe(401);
  });

  it("gives the API call a deadline and answers 503 no-store when it times out", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    try {
      const response = await call("gaa", SLIP_ID);
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ detail: "Download unavailable" });
      const init = fetchSpy.mock.calls[0]?.[1];
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("clears the header deadline once the headers arrive, so a streaming body is not cut off", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((_url, init) => {
        signal = init?.signal ?? undefined;
        return Promise.resolve(
          new Response("%PDF-1.7 test", {
            status: 200,
            headers: { "content-type": "application/pdf" },
          })
        );
      });
    try {
      const response = await call("gaa", SLIP_ID);
      expect(response.status).toBe(200);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(signal?.aborted).toBe(false);
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
