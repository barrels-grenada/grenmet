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
  resubmitLeaveRequest,
  submitLeaveRequest,
} from "@/lib/hr-leave-request";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1";
const URL_DAYS = `${API}/hr/leave/working-days`;
const URL_CREATE = `${API}/hr/leave-requests`;

const CREATED = {
  id: "44444444-4444-4444-8444-444444444444",
  user_id: "22222222-2222-4222-8222-222222222222",
  department_id: "dept-1",
  leave_type: "VACATION",
  start_date: "2026-12-21",
  end_date: "2026-12-24",
  days_requested: "4",
  days_with_pay: "0",
  days_without_pay: "0",
  professional_appointment_subtype: null,
  salary_in_advance: false,
  requires_acting_appointment: false,
  status: "SUBMITTED",
  workflow_status: "PENDING",
  created_at: "2026-12-12T15:00:00Z",
  updated_at: "2026-12-12T15:00:00Z",
};

function workingDaysBody(days: number) {
  return {
    start: "2026-12-21",
    end: "2026-12-24",
    calendar_days: 4,
    working_days: days,
    method: "weekdays",
    holidays: [],
  };
}

const VERSION = "55555555-5555-4555-8555-555555555555";
const COLLEAGUE = "66666666-6666-4666-8666-666666666666";

const FIELDS = {
  coApproverUserIds: [] as string[],
  daysRequested: null,
  departmentId: "dept-1",
  endDate: "2026-12-24",
  leaveType: "VACATION" as const,
  note: "",
  signatureVersion: VERSION,
  startDate: "2026-12-21",
};

const server = setupServer();
let daysSeen: Request[] = [];
let created: unknown[] = [];
let daysReply: () => Response = () => HttpResponse.json(workingDaysBody(4));
let createReply: () => Response = () =>
  HttpResponse.json(CREATED, { status: 201 });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(URL_DAYS, ({ request }) => {
      daysSeen.push(request);
      return daysReply();
    }),
    http.post(URL_CREATE, async ({ request }) => {
      created.push(await request.json());
      return createReply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  daysSeen = [];
  created = [];
  daysReply = () => HttpResponse.json(workingDaysBody(4));
  createReply = () => HttpResponse.json(CREATED, { status: 201 });
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail = "No") {
  return () => HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

describe("submitLeaveRequest", () => {
  it("counts working days when the days are blank and sends them with the department", async () => {
    const outcome = await submitLeaveRequest("tok-1", FIELDS);

    expect(outcome).toMatchObject({ ok: true, request: { id: CREATED.id } });
    const url = new URL(daysSeen[0]?.url ?? "");
    expect(url.searchParams.get("start")).toBe("2026-12-21");
    expect(url.searchParams.get("end")).toBe("2026-12-24");
    expect(url.searchParams.get("leave_type")).toBe("VACATION");
    expect(daysSeen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      department_id: "dept-1",
      leave_type: "VACATION",
      start_date: "2026-12-21",
      end_date: "2026-12-24",
      days_requested: "4",
      reason: null,
      as_draft: false,
      signature_version: VERSION,
      co_approver_user_ids: [],
    });
  });

  it("sends the chosen co-approvers with the signature version", async () => {
    await submitLeaveRequest("tok-1", {
      ...FIELDS,
      coApproverUserIds: [COLLEAGUE],
    });
    expect(created[0]).toMatchObject({
      signature_version: VERSION,
      co_approver_user_ids: [COLLEAGUE],
    });
  });

  it("passes on the API's refusal of a changed signature", async () => {
    createReply = problem(
      400,
      "Your saved signature changed or was deleted. Review it again before signing."
    );
    expect(await submitLeaveRequest("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "refused",
      message:
        "Your saved signature changed or was deleted. Review it again before signing.",
    });
  });

  it("sends typed days and the note without counting working days", async () => {
    await submitLeaveRequest("tok-1", {
      ...FIELDS,
      daysRequested: 0.5,
      leaveType: "CASUAL",
      note: "Morning only",
    });
    expect(daysSeen).toHaveLength(0);
    expect(created[0]).toMatchObject({
      days_requested: "0.5",
      leave_type: "CASUAL",
      reason: "Morning only",
    });
  });

  it("sends nothing when the dates hold no working days", async () => {
    daysReply = () => HttpResponse.json(workingDaysBody(0));
    expect(await submitLeaveRequest("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "no-working-days",
    });
    expect(created).toHaveLength(0);
  });

  it("passes the API's reason through for a refusal, without reporting", async () => {
    for (const status of [400, 403, 409]) {
      createReply = problem(status, `Refused ${status}`);
      expect(await submitLeaveRequest("tok-1", FIELDS)).toEqual({
        ok: false,
        reason: "refused",
        message: `Refused ${status}`,
      });
    }
    daysReply = problem(400, "Range too long");
    expect(await submitLeaveRequest("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "refused",
      message: "Range too long",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 422 to invalid without reporting", async () => {
    createReply = problem(422);
    expect(await submitLeaveRequest("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure with no leave details", async () => {
    createReply = problem(500);
    expect(
      await submitLeaveRequest("tok-1", { ...FIELDS, note: "Private note" })
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [, context] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect(context).toBe("hr-leave-request");
    expect(JSON.stringify(vi.mocked(reportError).mock.calls)).not.toContain(
      "Private note"
    );
  });
});

describe("resubmitLeaveRequest", () => {
  const RETURNED = {
    ...CREATED,
    acting_officer_id: "77777777-7777-4777-8777-777777777777",
    contact_phone: "4735550100",
    days_requested: "4.00",
    days_with_pay: "4.00",
    end_date: "2026-12-24",
    expected_return_date: "2026-12-28",
    status: "RETURNED",
  } as never;

  it("changes the request, keeps what the form does not ask, then sends it", async () => {
    const calls: [string, unknown][] = [];
    const answer = async ({ request }: { request: Request }) => {
      calls.push([
        `${request.method} ${new URL(request.url).pathname}`,
        await request.json(),
      ]);
      return HttpResponse.json(CREATED);
    };
    server.use(
      http.patch(`${URL_CREATE}/:id`, answer),
      http.post(`${URL_CREATE}/:id/submit`, answer)
    );
    expect((await resubmitLeaveRequest("tok-1", RETURNED, FIELDS)).ok).toBe(
      true
    );
    const path = `/api/v1/hr/leave-requests/${CREATED.id}`;
    expect(calls.map(([call]) => call)).toEqual([
      `PATCH ${path}`,
      `POST ${path}/submit`,
    ]);
    expect(calls[0]?.[1]).toMatchObject({
      contact_phone: "4735550100",
      days_with_pay: "4.00",
      expected_return_date: "2026-12-28",
    });
    expect(calls[1]?.[1]).toEqual({
      co_approver_user_ids: FIELDS.coApproverUserIds,
      signature_version: VERSION,
    });
    expect(created).toHaveLength(0);

    // Other days and another last day: the old split and return date no longer fit.
    await resubmitLeaveRequest("tok-1", RETURNED, {
      ...FIELDS,
      daysRequested: 3,
      endDate: "2026-12-23",
    });
    expect(calls[2]?.[1]).toMatchObject({
      contact_phone: "4735550100",
      days_requested: "3",
      days_with_pay: "0.0",
    });
    expect(calls[2]?.[1]).not.toHaveProperty("expected_return_date");
  });
});
