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
import { loadStatusStaffing, submitDailyStatus } from "@/lib/hr-daily-status";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_STAFFING = "http://localhost:8000/api/v1/hr/status-reports/staffing";
const URL_CREATE = "http://localhost:8000/api/v1/hr/status-reports";
const PERSON = "22222222-2222-4222-8222-222222222222";
const VERSION = "55555555-5555-4555-8555-555555555555";

const STAFFING = {
  department_id: "dept-1",
  report_date: "2026-12-15",
  shift_code: "M",
  entries: [
    {
      roster_assignment_id: "77777777-7777-4777-8777-777777777777",
      user_id: PERSON,
      employee_name: "Ada Roberts",
      scheduled_shift_code: "M",
      ends_next_day: false,
      availability: "SCHEDULED",
      personnel_status: "UNCONFIRMED",
    },
  ],
};

const CREATED = {
  report: {
    id: "44444444-4444-4444-8444-444444444444",
    department_id: "dept-1",
    report_date: "2026-12-15",
    shift_code: "M",
    submitted_by_user_id: PERSON,
    status: "SUBMITTED",
    created_at: "2026-12-15T15:00:00Z",
    updated_at: "2026-12-15T15:00:00Z",
  },
  entries: [],
};

const FIELDS = {
  affectedOperations: false,
  affectedOperationsExplanation: "",
  allEquipmentOperational: false,
  allPersonnelReportedOnTime: true,
  departmentId: "dept-1",
  entries: [{ userId: PERSON, personnelStatus: "PRESENT" as const }],
  equipmentIssueReason: "Radar down",
  equipmentRemedyAction: "Engineer called",
  generalRemarks: "Quiet",
  incidentExplanation: "",
  incidentReportsSubmitted: true,
  personnelExplanation: "",
  reportDate: "2026-12-15",
  shiftCode: "M" as const,
  requestId: "66666666-6666-4666-8666-666666666666",
  signatureVersion: VERSION,
};

const server = setupServer();
let seen: URL[] = [];
let bodies: unknown[] = [];
let keys: (string | null)[] = [];
let staffingReply: () => Response = () => HttpResponse.json(STAFFING);
let createReply: () => Response = () =>
  HttpResponse.json(CREATED, { status: 201 });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(URL_STAFFING, ({ request }) => {
      seen.push(new URL(request.url));
      return staffingReply();
    }),
    http.post(URL_CREATE, async ({ request }) => {
      keys.push(request.headers.get("idempotency-key"));
      bodies.push(await request.json());
      return createReply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  seen = [];
  bodies = [];
  keys = [];
  staffingReply = () => HttpResponse.json(STAFFING);
  createReply = () => HttpResponse.json(CREATED, { status: 201 });
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail = "No") {
  return () => HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

describe("loadStatusStaffing", () => {
  it("reads the planned staffing for the department, day and shift", async () => {
    const result = await loadStatusStaffing(
      "tok-1",
      "dept-1",
      "2026-12-15",
      "M"
    );
    expect(result).toMatchObject({ ok: true });
    expect(seen[0]?.searchParams.get("department_id")).toBe("dept-1");
    expect(seen[0]?.searchParams.get("report_date")).toBe("2026-12-15");
    expect(seen[0]?.searchParams.get("shift_code")).toBe("M");
  });

  it("passes the API's reason for a refusal without reporting", async () => {
    for (const status of [400, 403, 404]) {
      staffingReply = problem(status, `Refused ${status}`);
      expect(
        await loadStatusStaffing("tok-1", "dept-1", "2026-12-15", "M")
      ).toEqual({ ok: false, reason: "refused", message: `Refused ${status}` });
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports any other failure by id only", async () => {
    staffingReply = problem(500);
    expect(
      await loadStatusStaffing("tok-1", "dept-1", "2026-12-15", "M")
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-daily-status-staffing"
    );
  });
});

describe("submitDailyStatus", () => {
  it("files a submitted report with entries and the signature version", async () => {
    const outcome = await submitDailyStatus("tok-1", FIELDS);
    expect(outcome).toMatchObject({ ok: true });
    expect(keys).toEqual([FIELDS.requestId]);
    expect(bodies[0]).toMatchObject({
      department_id: "dept-1",
      report_date: "2026-12-15",
      shift_code: "M",
      all_personnel_reported_on_time: true,
      personnel_explanation: null,
      affected_operations: false,
      all_equipment_operational: false,
      equipment_issue_reason: "Radar down",
      equipment_remedy_action: "Engineer called",
      incident_reports_submitted: true,
      general_remarks: "Quiet",
      entries: [{ user_id: PERSON, personnel_status: "PRESENT" }],
      co_approver_user_ids: [],
      signature_version: VERSION,
      as_draft: false,
    });
  });

  it("drops the explanation of an answer that does not need one", async () => {
    await submitDailyStatus("tok-1", {
      ...FIELDS,
      allEquipmentOperational: true,
      personnelExplanation: "stray",
    });
    expect(bodies[0]).toMatchObject({
      equipment_issue_reason: null,
      equipment_remedy_action: null,
      personnel_explanation: null,
    });
  });

  it("passes the API's reason for a refusal, without reporting", async () => {
    for (const status of [400, 403, 404, 409]) {
      createReply = problem(status, `Refused ${status}`);
      expect(await submitDailyStatus("tok-1", FIELDS)).toEqual({
        ok: false,
        reason: "refused",
        message: `Refused ${status}`,
      });
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 422 to invalid, and reports other failures by id only", async () => {
    createReply = problem(422);
    expect(await submitDailyStatus("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "invalid",
    });
    createReply = problem(500);
    expect(await submitDailyStatus("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-daily-status"
    );
  });
});
