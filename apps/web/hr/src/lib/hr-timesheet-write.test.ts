import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { loadPlannedShifts, sendTimesheet } from "@/lib/hr-timesheet-write";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1/hr/timesheets";
const ID = "33333333-3333-4333-8333-333333333333";
const USER = "22222222-2222-4222-8222-222222222222";
const SHEET = {
  created_at: "2026-12-30T10:00:00Z",
  department_id: "gms",
  id: ID,
  period_end: "2027-01-02",
  period_start: "2026-12-27",
  status: "DRAFT",
  updated_at: "2026-12-30T10:00:00Z",
  user_id: USER,
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** The API with one answer to the sending; `deleted` holds the drafts it was told to delete. */
function api(answer: () => Response) {
  const deleted: unknown[] = [];
  let submitted: unknown;
  server.use(
    http.post(API, () =>
      HttpResponse.json({ entries: [], timesheet: SHEET }, { status: 201 })
    ),
    http.patch(`${API}/:id/submit`, async ({ request }) => {
      submitted = await request.json();
      return answer();
    }),
    http.delete(`${API}/:id`, ({ params }) => {
      deleted.push(params.id);
      return new HttpResponse(null, { status: 204 });
    })
  );
  return { deleted, submitted: () => submitted };
}

const send = () =>
  sendTimesheet("tok-1", {
    departmentId: "gms",
    entries: [],
    from: "2026-12-27",
    ruleReason: "",
    signatureVersion: USER,
    to: "2027-01-02",
  });

it("creates and sends, and keeps what was sent", async () => {
  const calls = api(() => HttpResponse.json({ ...SHEET, status: "SUBMITTED" }));
  expect(await send()).toEqual({ ok: true, value: { rules: [] } });
  expect(calls.submitted()).toEqual({
    mode: "SELF",
    rule_override_reason: null,
    signature_version: USER,
  });
  expect(calls.deleted).toEqual([]);
});

it("takes the draft away when a roster rule holds it back or the API refuses", async () => {
  const held = api(() =>
    HttpResponse.json(
      {
        code: "ROSTER_RULE_WARNINGS",
        detail: "Rules",
        violations: [
          {
            code: "MAX_DAILY_HOURS",
            detail: "9 hours",
            end_date: "2026-12-28",
            limit: "8",
            observed: "9",
            start_date: "2026-12-28",
            user_id: USER,
          },
        ],
      },
      { status: 409 }
    )
  );
  const outcome = await send();
  expect(outcome.ok && outcome.value.rules).toHaveLength(1);
  expect(held.deleted).toEqual([ID]);

  const refused = api(() =>
    HttpResponse.json({ detail: "Signature changed" }, { status: 409 })
  );
  expect(await send()).toMatchObject({ message: "Signature changed" });
  expect(refused.deleted).toEqual([ID]);
});

it("reads both months of a period and keeps only its days", async () => {
  const months: (string | null)[] = [];
  server.use(
    http.get(`${API}/prefill`, ({ request }) => {
      const period = new URL(request.url).searchParams.get("period");
      months.push(period);
      return HttpResponse.json({
        department_id: "gms",
        entries: ["02", "28"].map((day) => ({
          entry_date: `${period}-${day}`,
          roster_assignment_id: USER,
          roster_hours: "8",
          shift_code: "M",
          shift_label: "Morning",
        })),
        holidays: [],
        period,
        period_end: `${period}-28`,
        period_start: `${period}-01`,
        roster_published: true,
      });
    })
  );
  const load = await loadPlannedShifts("tok-1", "2026-12-27", "2027-01-02");
  expect(months.sort()).toEqual(["2026-12", "2027-01"]);
  expect(load.ok && load.value.map((entry) => entry.entry_date)).toEqual([
    "2026-12-28",
    "2027-01-02",
  ]);
});
