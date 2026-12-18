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
  loadUnionCoverage,
  saveUnionCoverage,
} from "@/lib/hr-setup-union-coverage";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1/hr/rosters";
const USER = "22222222-2222-4222-8222-222222222222";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const PROFILE = {
  user_id: USER,
  full_name: "Secret Person",
  employee_number: "E1",
  union_covered: true,
  worker_type: null,
  effective_worker_type: "SHIFT",
};

describe("loadUnionCoverage", () => {
  it("reads the department's profiles", async () => {
    server.use(
      http.get(`${API}/departments/dep-1/rule-profiles`, () =>
        HttpResponse.json({ data: [PROFILE], count: 1 })
      )
    );
    const load = await loadUnionCoverage("tok", "dep-1");
    expect(load.ok && load.profiles).toHaveLength(1);
  });

  it("treats 403 and 404 as expected, unreported refusals", async () => {
    server.use(
      http.get(`${API}/departments/dep-1/rule-profiles`, () =>
        HttpResponse.json({ detail: "no" }, { status: 403 })
      ),
      http.get(`${API}/departments/dep-2/rule-profiles`, () =>
        HttpResponse.json({ detail: "no" }, { status: 404 })
      )
    );
    expect(await loadUnionCoverage("tok", "dep-1")).toEqual({
      ok: false,
      reason: "not-admin",
    });
    expect(await loadUnionCoverage("tok", "dep-2")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports only the area and status on a server error, never the body", async () => {
    server.use(
      http.get(`${API}/departments/dep-1/rule-profiles`, () =>
        HttpResponse.json(
          { detail: "Secret Person union_covered true" },
          { status: 500 }
        )
      )
    );
    expect(await loadUnionCoverage("tok", "dep-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const [error, area] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect(area).toBe("hr-union-coverage-read");
    expect(String((error as Error).message)).not.toContain("Secret");
    expect(String((error as Error).message)).toContain("500");
  });
});

describe("saveUnionCoverage", () => {
  it("sends only the two fields", async () => {
    let body: unknown;
    server.use(
      http.put(`${API}/employees/${USER}/rule-profile`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(PROFILE);
      })
    );
    expect(await saveUnionCoverage("tok", USER, false, "NON_SHIFT")).toEqual({
      ok: true,
    });
    expect(body).toEqual({ union_covered: false, worker_type: "NON_SHIFT" });
  });

  it("maps a refusal without carrying the API's text, unreported", async () => {
    server.use(
      http.put(`${API}/employees/${USER}/rule-profile`, () =>
        HttpResponse.json({ detail: "Secret Person" }, { status: 403 })
      )
    );
    const outcome = await saveUnionCoverage("tok", USER, true, null);
    expect(outcome).toEqual({ ok: false, reason: "refused" });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a 500 by area and status only", async () => {
    server.use(
      http.put(`${API}/employees/${USER}/rule-profile`, () =>
        HttpResponse.json({ detail: "Secret Person" }, { status: 500 })
      )
    );
    expect(await saveUnionCoverage("tok", USER, true, null)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const [error] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect((error as Error).message).not.toContain("Secret");
  });
});
