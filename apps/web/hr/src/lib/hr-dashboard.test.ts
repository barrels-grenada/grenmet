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
import { loadLeaveWaiting, loadRosterCover } from "@/lib/hr-dashboard";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost:8000/api/v1/hr";
const ORG_ID = "11111111-1111-4111-8111-111111111111";
const DEPT = "22222222-2222-4222-8222-222222222222";
const DEPARTMENTS = {
  data: [
    { id: DEPT, organisation_id: ORG_ID, code: "OPS", name: "Operations" },
  ],
  count: 1,
};
const INBOX = {
  data: [
    {
      instance_id: "33333333-3333-4333-8333-333333333333",
      workflow_type: "LEAVE_REQUEST",
      entity_type: "leave_request",
      entity_id: "44444444-4444-4444-8444-444444444444",
      department_id: DEPT,
      requested_by_user_id: "55555555-5555-4555-8555-555555555555",
      requester_name: "Test Person",
      submitted_at: "2026-12-16T15:00:00Z",
      current_step_order: 1,
      step_is_named: false,
    },
  ],
  count: 1,
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const refuse = (status: number) => () =>
  HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });

describe("loadLeaveWaiting", () => {
  it("narrows the inbox to the organisation's departments", async () => {
    server.use(
      http.get(`${BASE}/workflows/instances/inbox`, () =>
        HttpResponse.json(INBOX)
      ),
      http.get(`${BASE}/departments`, () => HttpResponse.json(DEPARTMENTS))
    );
    const load = await loadLeaveWaiting("tok-1", ORG_ID);
    expect(load).toMatchObject({ ok: true });
    expect(load.ok && load.value.items).toHaveLength(1);
  });

  it("counts requests without naming them when departments are refused", async () => {
    server.use(
      http.get(`${BASE}/workflows/instances/inbox`, () =>
        HttpResponse.json(INBOX)
      ),
      http.get(`${BASE}/departments`, refuse(403))
    );
    const load = await loadLeaveWaiting("tok-1", ORG_ID);
    expect(load).toMatchObject({
      ok: true,
      value: { items: [], elsewhere: 1 },
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("is not granted without the inbox permission, and not reported", async () => {
    server.use(
      http.get(`${BASE}/workflows/instances/inbox`, refuse(403)),
      http.get(`${BASE}/departments`, () => HttpResponse.json(DEPARTMENTS))
    );
    expect(await loadLeaveWaiting("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure by id and says unavailable", async () => {
    server.use(
      http.get(`${BASE}/workflows/instances/inbox`, refuse(500)),
      http.get(`${BASE}/departments`, () => HttpResponse.json(DEPARTMENTS))
    );
    expect(await loadLeaveWaiting("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-dashboard-inbox"
    );
  });
});

function departments(count: number) {
  const data = Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    organisation_id: ORG_ID,
    code: `D${i + 1}`,
    name: `Department ${i + 1}`,
  }));
  server.use(
    http.get(`${BASE}/departments`, () => HttpResponse.json({ data, count }))
  );
  return data;
}

describe("loadRosterCover", () => {
  it("finds the only shift in department 17, six reads at a time", async () => {
    const list = departments(17);
    let seen: URL | undefined;
    const roster = await import("@/lib/hr-roster");
    const read = roster.loadRosterWindow;
    let active = 0;
    let peak = 0;
    const reads = vi
      .spyOn(roster, "loadRosterWindow")
      .mockImplementation((token, range) => {
        active += 1;
        peak = Math.max(peak, active);
        return read(token, range).finally(() => {
          active -= 1;
        });
      });
    server.use(
      http.get(`${BASE}/rosters/assignments`, ({ request }) => {
        seen = new URL(request.url);
        if (seen.searchParams.get("department_id") !== list.at(-1)?.id) {
          return HttpResponse.json({ data: [], count: 0 });
        }
        return HttpResponse.json({
          data: [
            {
              user_id: "55555555-5555-4555-8555-555555555555",
              display_name: "A",
              assignment_date: seen.searchParams.get("start"),
              shift_code: "D",
              label: "Day",
              category: "WORK",
              all_day: true,
              is_draft: false,
              availability: "LEAVE",
            },
          ],
          count: 1,
        });
      })
    );
    const load = await loadRosterCover("tok-1", ORG_ID);
    expect(seen?.searchParams.get("scope")).toBe("department");
    expect(seen?.searchParams.get("start")).toBe(seen?.searchParams.get("end"));
    expect(load.ok && load.value.rows).toMatchObject([
      { department: "Department 17", rostered: 1, away: 1 },
    ]);
    expect(reads).toHaveBeenCalledTimes(17);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it.each([403, 500])("counts successful reads after a %i", async (status) => {
    const list = departments(17);
    server.use(
      http.get(`${BASE}/rosters/assignments`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        return query.get("department_id") === list[0]?.id
          ? refuse(status)()
          : HttpResponse.json({ data: [], count: 0 });
      })
    );
    expect(await loadRosterCover("tok-1", ORG_ID)).toMatchObject({
      ok: true,
      value: { departmentsRead: 16, departmentsTotal: 17, failed: 1, rows: [] },
    });
  });

  it.each([
    // Department 7 hangs, so the third group is never asked.
    { answers: (n: number) => n !== 7, asked: 12, read: 11 },
    { answers: () => false, asked: 6, read: 0 },
  ])("gives all reads together ten seconds ($read answer)", async (c) => {
    vi.useFakeTimers();
    const roster = await import("@/lib/hr-roster");
    const list = Array.from({ length: 17 }, (_, i) => ({
      id: String(i + 1),
      organisation_id: ORG_ID,
      code: `D${i + 1}`,
      name: `Department ${i + 1}`,
    }));
    vi.spyOn(roster, "loadRosterDepartments").mockResolvedValue({
      ok: true,
      value: list,
    });
    const reads = vi
      .spyOn(roster, "loadRosterWindow")
      .mockImplementation((_token, { departmentId }) =>
        c.answers(Number(departmentId))
          ? Promise.resolve({ ok: true, value: [] })
          : new Promise(() => undefined)
      );
    const done = vi.fn();
    const load = loadRosterCover("tok-1", ORG_ID);
    void load.then(done);
    await vi.advanceTimersByTimeAsync(9999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect(await load).toMatchObject(
      c.read === 0
        ? { ok: false, reason: "unavailable" }
        : {
            ok: true,
            value: {
              departmentsRead: c.read,
              departmentsTotal: 17,
              failed: 17 - c.read,
            },
          }
    );
    expect(reads).toHaveBeenCalledTimes(c.asked);
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("stops at 60 and keeps the total number of departments", async () => {
    departments(61);
    let reads = 0;
    server.use(
      http.get(`${BASE}/rosters/assignments`, () => {
        reads += 1;
        return HttpResponse.json({ data: [], count: 0 });
      })
    );
    const load = await loadRosterCover("tok-1", ORG_ID);
    expect(reads).toBe(60);
    expect(load).toMatchObject({
      ok: true,
      value: { departmentsRead: 60, departmentsTotal: 61, failed: 0, rows: [] },
    });
  });

  it("is not granted when departments are refused", async () => {
    server.use(http.get(`${BASE}/departments`, refuse(403)));
    expect(await loadRosterCover("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
  });

  it.each([403, 500])("all reads fail with %i", async (status) => {
    server.use(
      http.get(`${BASE}/departments`, () => HttpResponse.json(DEPARTMENTS)),
      http.get(`${BASE}/rosters/assignments`, refuse(status))
    );
    expect(await loadRosterCover("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});
