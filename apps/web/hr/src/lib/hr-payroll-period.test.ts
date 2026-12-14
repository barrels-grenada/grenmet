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
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ORG_ID = "gaa";
const PERIOD_ID = "33333333-3333-4333-8333-333333333333";
const URL_READ = `http://localhost:8000/api/v1/hr/payroll/periods/${PERIOD_ID}`;

function detail(organisationId: string) {
  return {
    period: {
      id: PERIOD_ID,
      calendar_id: "44444444-4444-4444-8444-444444444444",
      calendar_name: "Monthly",
      organisation_id: organisationId,
      start_date: "2026-11-01",
      end_date: "2026-11-30",
      status: "OPEN",
      workflow_instance_id: null,
      review_status: null,
      computed_at: null,
      submitted_at: null,
      approved_at: null,
      exported_at: null,
      export_count: 0,
      closed_at: null,
    },
    totals: [],
    employee_count: 0,
    line_count: 0,
    allowed_actions: [],
    prepared_by_caller: false,
    overtime_bands_available: false,
  };
}

const server = setupServer();
let seen: Request[] = [];
let reply: () => Response = () => HttpResponse.json(detail(ORG_ID));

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
  reply = () => HttpResponse.json(detail(ORG_ID));
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number) {
  return () =>
    HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadPayPeriod", () => {
  it("reads the period with the bearer token", async () => {
    const load = await loadPayPeriod("tok-1", ORG_ID, PERIOD_ID);
    expect(load.ok).toBe(true);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
  });

  it("treats a period of another organisation as not granted", async () => {
    reply = () => HttpResponse.json(detail("other"));
    expect(await loadPayPeriod("tok-1", ORG_ID, PERIOD_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([403, 404])(
    "maps %i to not-granted without reporting",
    async (status) => {
      reply = problem(status);
      expect(await loadPayPeriod("tok-1", ORG_ID, PERIOD_ID)).toEqual({
        ok: false,
        reason: "not-granted",
      });
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("reports other failures", async () => {
    reply = problem(500);
    expect(await loadPayPeriod("tok-1", ORG_ID, PERIOD_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});
