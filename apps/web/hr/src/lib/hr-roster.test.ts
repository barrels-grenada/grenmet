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
import {
  loadMyRoster,
  loadRosterDepartments,
  loadRosterPeriods,
  loadRosterWindow,
} from "@/lib/hr-roster";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost:8000/api/v1/hr";
const ORG_ID = "11111111-1111-4111-8111-111111111111";

const DEPARTMENTS = {
  data: [
    {
      id: "dept-1",
      organisation_id: ORG_ID,
      code: "OPS",
      name: "Operations",
    },
  ],
  count: 1,
};
const PERIODS = {
  data: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      department_id: "dept-1",
      period_start: "2026-12-01",
      period_end: "2026-12-14",
      status: "PUBLISHED",
      created_by_user_id: "22222222-2222-4222-8222-222222222222",
      created_at: "2026-11-20T10:00:00Z",
      updated_at: "2026-11-20T10:00:00Z",
    },
  ],
  count: 1,
  caller_actions: ["edit", "publish"],
};
const CALENDAR = {
  data: [
    {
      user_id: "22222222-2222-4222-8222-222222222222",
      display_name: "Alex Example",
      roster_name: null,
      assignment_date: "2026-12-01",
      shift_code: "D",
      label: "Day",
      category: "WORK",
      starts_at_local: "2026-12-01T07:00:00",
      ends_at_local: "2026-12-01T15:00:00",
      all_day: false,
      is_draft: false,
      availability: "SCHEDULED",
    },
  ],
  count: 1,
};

const server = setupServer();
let seen: Request[] = [];
let reply: () => Response = () => HttpResponse.json({});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(`${BASE}/departments`, ({ request }) => {
      seen.push(request);
      return reply();
    }),
    http.get(`${BASE}/rosters/periods`, ({ request }) => {
      seen.push(request);
      return reply();
    }),
    http.get(`${BASE}/rosters/assignments`, ({ request }) => {
      seen.push(request);
      return reply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  seen = [];
  reply = () => HttpResponse.json({});
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number) {
  return () =>
    HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadRosterDepartments", () => {
  it("asks for the organisation's departments with the bearer token", async () => {
    reply = () => HttpResponse.json(DEPARTMENTS);
    const load = await loadRosterDepartments("tok-1", ORG_ID);
    expect(load).toMatchObject({ ok: true });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(
      new URL(seen[0]?.url ?? "").searchParams.get("organisation_id")
    ).toBe(ORG_ID);
  });

  it("maps 403 to not-granted without reporting", async () => {
    reply = problem(403);
    expect(await loadRosterDepartments("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 404 to not-granted without reporting", async () => {
    reply = problem(404);
    expect(await loadRosterDepartments("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure and never presents it as an empty list", async () => {
    reply = problem(500);
    expect(await loadRosterDepartments("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("treats an unreadable body as unavailable", async () => {
    reply = () => HttpResponse.json({ nonsense: true });
    expect(await loadRosterDepartments("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("loadRosterPeriods", () => {
  it("reads the department's periods", async () => {
    reply = () => HttpResponse.json(PERIODS);
    const load = await loadRosterPeriods("tok-1", "dept-1");
    expect(load).toMatchObject({
      ok: true,
      value: { callerActions: ["edit", "publish"] },
    });
    expect(load.ok && load.value.periods).toHaveLength(1);
    expect(new URL(seen[0]?.url ?? "").searchParams.get("department_id")).toBe(
      "dept-1"
    );
  });

  it("treats a reply without caller_actions as no actions", async () => {
    reply = () =>
      HttpResponse.json({ data: PERIODS.data, count: PERIODS.count });
    const load = await loadRosterPeriods("tok-1", "dept-1");
    expect(load.ok && load.value.callerActions).toEqual([]);
  });

  it("maps 403 to not-granted and 500 to unavailable", async () => {
    reply = problem(403);
    expect(await loadRosterPeriods("tok-1", "dept-1")).toEqual({
      ok: false,
      reason: "not-granted",
    });
    reply = problem(500);
    expect(await loadRosterPeriods("tok-1", "dept-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe("loadRosterWindow", () => {
  it("asks for the department scope over the window", async () => {
    reply = () => HttpResponse.json(CALENDAR);
    const load = await loadRosterWindow("tok-1", {
      departmentId: "dept-1",
      start: "2026-12-01",
      end: "2026-12-14",
    });
    expect(load).toMatchObject({ ok: true });
    const params = new URL(seen[0]?.url ?? "").searchParams;
    expect(params.get("scope")).toBe("department");
    expect(params.get("department_id")).toBe("dept-1");
    expect(params.get("start")).toBe("2026-12-01");
    expect(params.get("end")).toBe("2026-12-14");
  });

  it("maps 403 and 404 to not-granted, other failures to unavailable", async () => {
    const args = {
      departmentId: "dept-1",
      start: "2026-12-01",
      end: "2026-12-14",
    };
    reply = problem(403);
    expect(await loadRosterWindow("tok-1", args)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    reply = problem(404);
    expect(await loadRosterWindow("tok-1", args)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
    reply = problem(400);
    expect(await loadRosterWindow("tok-1", args)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe("loadMyRoster", () => {
  it("asks for the caller's own scope, with no department", async () => {
    reply = () => HttpResponse.json(CALENDAR);
    const load = await loadMyRoster("tok-1", {
      start: "2026-12-13",
      end: "2027-01-09",
    });
    expect(load).toMatchObject({ ok: true });
    const params = new URL(seen[0]?.url ?? "").searchParams;
    expect(params.get("scope")).toBe("me");
    expect(params.has("department_id")).toBe(false);
  });

  it("reports a failure and never shows it as no shifts", async () => {
    reply = problem(500);
    expect(
      await loadMyRoster("tok-1", { start: "2026-12-13", end: "2027-01-09" })
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
