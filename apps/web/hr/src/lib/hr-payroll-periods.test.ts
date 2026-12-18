import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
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
import { loadPayPeriods } from "@/lib/hr-payroll-periods";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_READ = "http://localhost:8000/api/v1/hr/payroll/periods";
const ORG_ID = "11111111-1111-4111-8111-111111111111";

const server = setupServer();
let seen: Request[] = [];
let reply: () => Response = () => HttpResponse.json({ data: [], count: 0 });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(URL_READ, ({ request }) => {
      seen.push(request);
      return reply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  seen = [];
  reply = () => HttpResponse.json({ data: [], count: 0 });
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number) {
  return () =>
    HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadPayPeriods", () => {
  it("reads the organisation's periods with the bearer token", async () => {
    const load = await loadPayPeriods("tok-1", ORG_ID);
    expect(load).toEqual({ ok: true, periods: [], total: 0 });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(
      new URL(seen[0]?.url ?? "").searchParams.get("organisation_id")
    ).toBe(ORG_ID);
  });

  it.each([403, 404])(
    "maps %i to not-granted without reporting",
    async (status) => {
      reply = problem(status);
      expect(await loadPayPeriods("tok-1", ORG_ID)).toEqual({
        ok: false,
        reason: "not-granted",
      });
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("reports other failures and never returns an empty list", async () => {
    reply = problem(500);
    expect(await loadPayPeriods("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});
