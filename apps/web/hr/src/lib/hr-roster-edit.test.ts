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
  loadAssignableShifts,
  moveRosterPeriod,
  saveRosterAssignments,
} from "@/lib/hr-roster-edit";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost:8000/api/v1/hr/rosters";
const PERIOD = "33333333-3333-4333-8333-333333333333";
const USER_A = "22222222-2222-4222-8222-222222222222";
const USER_B = "44444444-4444-4444-8444-444444444444";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(
  status: number,
  detail: string,
  code?: string,
  extra: Record<string, unknown> = {}
) {
  return () =>
    HttpResponse.json({ detail, code, errors: [], ...extra }, { status });
}

const BATCH = {
  dates: ["2026-12-01", "2026-12-02"],
  overrideReason: "",
  periodId: PERIOD,
  shiftCode: "D",
  userIds: [USER_A, USER_B],
};

describe("saveRosterAssignments", () => {
  it("sends one assignment per person per day with the bearer token", async () => {
    let body: unknown;
    let auth: string | null = null;
    server.use(
      http.post(`${BASE}/assignments/bulk`, async ({ request }) => {
        body = await request.json();
        auth = request.headers.get("authorization");
        return HttpResponse.json([]);
      })
    );
    expect(await saveRosterAssignments("tok-1", BATCH)).toEqual({ ok: true });
    expect(auth).toBe("Bearer tok-1");
    const sent = body as {
      assignments: unknown[];
      roster_period_id: string;
      rule_override_reason: string | null;
    };
    expect(sent.roster_period_id).toBe(PERIOD);
    expect(sent.assignments).toHaveLength(4);
    expect(sent.rule_override_reason).toBeNull();
  });

  it("asks for a reason on roster rule warnings and sends it when given", async () => {
    const bodies: { rule_override_reason: string | null }[] = [];
    server.use(
      http.post(`${BASE}/assignments/bulk`, async ({ request }) => {
        const body = (await request.json()) as {
          rule_override_reason: string | null;
        };
        bodies.push(body);
        return body.rule_override_reason
          ? HttpResponse.json([])
          : problem(
              409,
              "1 roster rule warning: give a reason to save anyway",
              "ROSTER_RULE_WARNINGS",
              {
                context: "ROSTER_CHANGE",
                violations: [
                  {
                    code: "MAX_CONSECUTIVE_DAYS",
                    user_id: USER_A,
                    start_date: "2026-12-01",
                    end_date: "2026-12-07",
                    observed: "7",
                    limit: "5",
                    detail: "7 consecutive shifts; maximum is 5",
                  },
                ],
              }
            )();
      })
    );
    expect(await saveRosterAssignments("tok-1", BATCH)).toMatchObject({
      ok: false,
      reason: "needs-reason",
      violations: [{ code: "MAX_CONSECUTIVE_DAYS", user_id: USER_A }],
    });
    expect(
      await saveRosterAssignments("tok-1", {
        ...BATCH,
        overrideReason: "Cover for sickness",
      })
    ).toEqual({ ok: true });
    expect(bodies[1]?.rule_override_reason).toBe("Cover for sickness");
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    [403, "Permission denied"],
    [400, "A closed roster cannot be edited"],
    [404, "Roster period not found"],
  ])(
    "returns the reason for a %i without reporting it",
    async (status, detail) => {
      server.use(
        http.post(`${BASE}/assignments/bulk`, problem(status, detail))
      );
      expect(await saveRosterAssignments("tok-1", BATCH)).toEqual({
        ok: false,
        reason: "refused",
        message: detail,
      });
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("reports a server failure without names and says unavailable", async () => {
    server.use(http.post(`${BASE}/assignments/bulk`, problem(500, "boom")));
    expect(await saveRosterAssignments("tok-1", BATCH)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-roster-save"
    );
  });

  it("refuses a malformed id before any request", async () => {
    expect(
      await saveRosterAssignments("tok-1", { ...BATCH, periodId: "nope" })
    ).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("moveRosterPeriod", () => {
  const period = {
    id: PERIOD,
    department_id: "d",
    period_start: "2026-12-01",
    period_end: "2026-12-14",
    status: "PUBLISHED",
    created_by_user_id: USER_A,
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
  };

  it("publishes with PATCH and no body when there is no override", async () => {
    let method = "";
    server.use(
      http.patch(`${BASE}/periods/${PERIOD}/publish`, ({ request }) => {
        method = request.method;
        return HttpResponse.json(period);
      })
    );
    expect(await moveRosterPeriod("tok-1", "publish", PERIOD, "")).toEqual({
      ok: true,
    });
    expect(method).toBe("PATCH");
  });

  it("shows a refusal when the person may edit but not publish", async () => {
    server.use(
      http.patch(
        `${BASE}/periods/${PERIOD}/publish`,
        problem(403, "Permission denied")
      )
    );
    expect(await moveRosterPeriod("tok-1", "publish", PERIOD, "")).toEqual({
      ok: false,
      reason: "refused",
      message: "Permission denied",
    });
  });

  it("closes through the close route", async () => {
    server.use(
      http.patch(`${BASE}/periods/${PERIOD}/close`, () =>
        HttpResponse.json({ ...period, status: "CLOSED" })
      )
    );
    expect(await moveRosterPeriod("tok-1", "close", PERIOD, "")).toEqual({
      ok: true,
    });
  });
});

describe("loadAssignableShifts", () => {
  it("treats a 403 on the management list as not allowed to edit, unreported", async () => {
    server.use(http.get(`${BASE}/shifts`, problem(403, "Permission denied")));
    expect(await loadAssignableShifts("tok-1")).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("returns only active shifts", async () => {
    const shift = (code: string, active: boolean) => ({
      code,
      label: code,
      category: "WORK",
      ends_next_day: false,
      counts_as_work_hours: true,
      needs_reason: false,
      needs_approval: false,
      is_active: active,
    });
    server.use(
      http.get(`${BASE}/shifts`, () =>
        HttpResponse.json({
          data: [shift("D", true), shift("X", false)],
          count: 2,
        })
      )
    );
    const load = await loadAssignableShifts("tok-1");
    expect(load.ok && load.value.map((s) => s.code)).toEqual(["D"]);
  });
});
