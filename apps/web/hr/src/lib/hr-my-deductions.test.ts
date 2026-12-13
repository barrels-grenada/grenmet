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
import { loadMyDeductions } from "@/lib/hr-my-deductions";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_READ = "http://localhost:8000/api/v1/hr/payroll/me/deductions";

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

describe("loadMyDeductions", () => {
  it("reads the caller's deductions with the bearer token", async () => {
    expect(await loadMyDeductions("tok-1")).toEqual({
      ok: true,
      deductions: [],
    });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
  });

  it("maps 403 to not-granted without reporting", async () => {
    reply = problem(403);
    expect(await loadMyDeductions("tok-1")).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports other failures and never returns an empty list", async () => {
    reply = problem(500);
    expect(await loadMyDeductions("tok-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});
