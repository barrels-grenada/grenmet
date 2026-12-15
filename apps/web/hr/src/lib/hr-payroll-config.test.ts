import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  loadExportSettings,
  loadPayRates,
  loadPayTables,
} from "@/lib/hr-payroll-config";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost:8000/api/v1/hr/payroll";
const ORG_ID = "11111111-1111-4111-8111-111111111111";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const problem = (status: number, code = "x", detail = "No") =>
  HttpResponse.json({ detail, code, errors: [] }, { status });

describe("loadExportSettings", () => {
  it("reads the organisation's settings with the bearer token", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(`${BASE}/export-settings`, ({ request }) => {
        seen = request;
        return HttpResponse.json({
          organisation_id: ORG_ID,
          bank_columns: ["employee_name"],
          gl_accounts: { NET_PAY_PAYABLE: "2100" },
          available_bank_columns: ["employee_name"],
        });
      })
    );
    const load = await loadExportSettings("tok-1", ORG_ID);
    expect(load.ok).toBe(true);
    expect(seen?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(new URL(seen?.url ?? "").searchParams.get("organisation_id")).toBe(
      ORG_ID
    );
  });

  it.each([403, 404])("maps %i to not-granted unreported", async (status) => {
    server.use(http.get(`${BASE}/export-settings`, () => problem(status)));
    expect(await loadExportSettings("t", ORG_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps a step-up refusal to step-up unreported", async () => {
    server.use(
      http.get(`${BASE}/export-settings`, () =>
        problem(403, "step_up_required", "Step-up needed")
      )
    );
    expect(await loadExportSettings("t", ORG_ID)).toEqual({
      ok: false,
      reason: "step-up",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports other failures by id only", async () => {
    server.use(http.get(`${BASE}/export-settings`, () => problem(500)));
    expect(await loadExportSettings("t", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-payroll-export-settings"
    );
  });

  it("treats a malformed body as unavailable", async () => {
    server.use(
      http.get(`${BASE}/export-settings`, () => HttpResponse.json({ no: 1 }))
    );
    const load = await loadExportSettings("t", ORG_ID);
    expect(load).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("loadPayRates", () => {
  it("reads each part separately, so one refusal leaves the rest", async () => {
    server.use(
      http.get(`${BASE}/basic-pay`, () => problem(403)),
      http.get(`${BASE}/rates`, () => HttpResponse.json({ data: [] })),
      http.get(`${BASE}/items`, () =>
        HttpResponse.json({ data: [], overtime_bands_available: false })
      )
    );
    const load = await loadPayRates("t", ORG_ID);
    expect(load.basicPay).toEqual({ ok: false, reason: "not-granted" });
    expect(load.rates.ok).toBe(true);
    expect(load.items.ok).toBe(true);
  });
});

describe("loadPayTables", () => {
  it("asks for up to 500 pay profiles for names", async () => {
    let profiles: Request | undefined;
    server.use(
      http.get(`${BASE}/statutory-tables`, () =>
        HttpResponse.json({
          tax_tables: [],
          social_insurance: [],
          deduction_types: [],
        })
      ),
      http.get(`${BASE}/employee-deductions`, () =>
        HttpResponse.json({ data: [] })
      ),
      http.get(`${BASE}/profiles`, ({ request }) => {
        profiles = request;
        return HttpResponse.json({
          data: [],
          count: 0,
          calendar_override_reason_visible: false,
        });
      })
    );
    const load = await loadPayTables("t", ORG_ID);
    expect(load.tables.ok && load.enrolments.ok && load.profiles.ok).toBe(true);
    expect(new URL(profiles?.url ?? "").searchParams.get("limit")).toBe("500");
  });
});
