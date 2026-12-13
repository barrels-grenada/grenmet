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
import { loadMyPayslips } from "@/lib/hr-my-payslips";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_READ = "http://localhost:8000/api/v1/hr/payroll/me/payslips";

const server = setupServer();
let seen: Request[] = [];
let reply: () => Response = () => HttpResponse.json({ data: [] });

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
  reply = () => HttpResponse.json({ data: [] });
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number) {
  return () =>
    HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadMyPayslips", () => {
  it("reads the caller's own payslips with the bearer token", async () => {
    const load = await loadMyPayslips("tok-1");
    expect(load).toMatchObject({ ok: true, list: { data: [] } });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 403 (no permission or no two-step session) to not-granted without reporting", async () => {
    reply = problem(403);
    expect(await loadMyPayslips("tok-1")).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure and never presents it as an empty list", async () => {
    reply = problem(500);
    expect(await loadMyPayslips("tok-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
