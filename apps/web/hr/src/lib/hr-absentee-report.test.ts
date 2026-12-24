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
import { submitAbsenteeReport } from "@/lib/hr-absentee-report";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_CREATE = "http://localhost:8000/api/v1/hr/absentee-reports";
const SELF = "22222222-2222-4222-8222-222222222222";
const VERSION = "55555555-5555-4555-8555-555555555555";

const CREATED = {
  id: "44444444-4444-4444-8444-444444444444",
  user_id: SELF,
  department_id: "dept-1",
  report_date: "2026-12-15",
  reason: "UNCERTIFIED_SICK",
  contact_attempted: true,
  replacement_arranged: false,
  status: "SUBMITTED",
  submitted_by_user_id: SELF,
  created_at: "2026-12-15T15:00:00Z",
  updated_at: "2026-12-15T15:00:00Z",
};

const FIELDS = {
  contactAttempted: true,
  contactMethod: "Phone",
  departmentId: "dept-1",
  endTime: "",
  expectedShiftCode: "",
  notes: "",
  reason: "UNCERTIFIED_SICK" as const,
  reportDate: "2026-12-15",
  requestId: "66666666-6666-4666-8666-666666666666",
  signatureVersion: VERSION,
  startTime: "",
  userId: SELF,
};

const server = setupServer();
let created: Request[] = [];
let bodies: unknown[] = [];
let reply: () => Response = () => HttpResponse.json(CREATED, { status: 201 });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.post(URL_CREATE, async ({ request }) => {
      created.push(request.clone());
      bodies.push(await request.json());
      return reply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  created = [];
  bodies = [];
  reply = () => HttpResponse.json(CREATED, { status: 201 });
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail = "No") {
  return () => HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

describe("submitAbsenteeReport", () => {
  it("files a submitted report for the person with the signature version", async () => {
    const outcome = await submitAbsenteeReport("tok-1", FIELDS);

    expect(outcome).toMatchObject({ ok: true, report: { id: CREATED.id } });
    expect(created[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(created[0]?.headers.get("idempotency-key")).toBe(FIELDS.requestId);
    expect(bodies[0]).toMatchObject({
      user_id: SELF,
      department_id: "dept-1",
      report_date: "2026-12-15",
      reason: "UNCERTIFIED_SICK",
      notes: null,
      absence_start_time: null,
      contact_attempted: true,
      contact_method: "Phone",
      signature_version: VERSION,
      as_draft: false,
    });
  });

  it("drops the contact method when no contact was made", async () => {
    await submitAbsenteeReport("tok-1", {
      ...FIELDS,
      contactAttempted: false,
      notes: "Flu",
      startTime: "08:00",
      endTime: "16:00",
      expectedShiftCode: "D",
    });
    expect(bodies[0]).toMatchObject({
      contact_attempted: false,
      contact_method: null,
      notes: "Flu",
      absence_start_time: "08:00",
      absence_end_time: "16:00",
      expected_shift_code: "D",
    });
  });

  it("passes the API's reason through for a refusal, without reporting", async () => {
    for (const status of [400, 403, 404, 409]) {
      reply = problem(status, `Refused ${status}`);
      expect(await submitAbsenteeReport("tok-1", FIELDS)).toEqual({
        ok: false,
        reason: "refused",
        message: `Refused ${status}`,
      });
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 422 to invalid and refuses a bad time before sending", async () => {
    reply = problem(422);
    expect(await submitAbsenteeReport("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await submitAbsenteeReport("tok-1", { ...FIELDS, startTime: "8am" })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(created).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure with no report details", async () => {
    reply = problem(500);
    expect(
      await submitAbsenteeReport("tok-1", { ...FIELDS, notes: "Private note" })
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [, context] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect(context).toBe("hr-absentee-report");
    expect(JSON.stringify(vi.mocked(reportError).mock.calls)).not.toContain(
      "Private note"
    );
  });
});
