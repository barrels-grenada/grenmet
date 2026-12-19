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

describe("loadRosterCover", () => {
  it("reads today for each department and counts who is away", async () => {
    let seen: URL | undefined;
    server.use(
      http.get(`${BASE}/departments`, () => HttpResponse.json(DEPARTMENTS)),
      http.get(`${BASE}/rosters/assignments`, ({ request }) => {
        seen = new URL(request.url);
        return HttpResponse.json({
          data: [
            {
              user_id: "55555555-5555-4555-8555-555555555555",
              display_name: "A",
              assignment_date: "2026-12-19",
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
    expect(load.ok && load.value.rows[0]).toMatchObject({
      department: "Operations",
      rostered: 1,
      away: 1,
    });
  });

  it("reads at most twelve departments and says how many there are", async () => {
    let reads = 0;
    server.use(
      http.get(`${BASE}/departments`, () =>
        HttpResponse.json({
          data: Array.from({ length: 15 }, (_, i) => ({
            id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
            organisation_id: ORG_ID,
            code: `D${i}`,
            name: `Department ${i}`,
          })),
          count: 15,
        })
      ),
      http.get(`${BASE}/rosters/assignments`, () => {
        reads += 1;
        return HttpResponse.json({ data: [], count: 0 });
      })
    );
    const load = await loadRosterCover("tok-1", ORG_ID);
    expect(reads).toBe(12);
    expect(load.ok && load.value.departmentsTotal).toBe(15);
  });

  it("is not granted when departments are refused", async () => {
    server.use(http.get(`${BASE}/departments`, refuse(403)));
    expect(await loadRosterCover("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
  });

  it("is unavailable when every department read fails", async () => {
    server.use(
      http.get(`${BASE}/departments`, () => HttpResponse.json(DEPARTMENTS)),
      http.get(`${BASE}/rosters/assignments`, refuse(500))
    );
    expect(await loadRosterCover("tok-1", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});
