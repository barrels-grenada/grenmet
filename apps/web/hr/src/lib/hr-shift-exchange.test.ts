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
import { submitShiftExchange } from "@/lib/hr-shift-exchange";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_CREATE = "http://localhost:8000/api/v1/hr/shift-swaps";
const SELF = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
const VERSION = "55555555-5555-4555-8555-555555555555";

const CREATED = {
  id: "44444444-4444-4444-8444-444444444444",
  requesting_user_id: SELF,
  counterpart_user_id: COLLEAGUE,
  department_id: "dept-1",
  swap_type: "TEMPORARY",
  source_date: "2026-12-20",
  source_shift_code: "D",
  target_date: "2026-12-22",
  target_shift_code: "N",
  counterpart_agreed: false,
  status: "SUBMITTED",
  submitted_by_user_id: SELF,
  created_at: "2026-12-15T15:00:00Z",
  updated_at: "2026-12-15T15:00:00Z",
};

const FIELDS = {
  counterpartUserId: COLLEAGUE,
  departmentId: "dept-1",
  effectiveDate: "",
  reason: "",
  restorationDate: "",
  signatureVersion: VERSION,
  sourceDate: "2026-12-20",
  sourceShiftCode: "D",
  swapType: "TEMPORARY" as const,
  targetDate: "2026-12-22",
  targetShiftCode: "N",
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

describe("submitShiftExchange", () => {
  it("files a submitted exchange with the signature version and no co-approvers", async () => {
    const outcome = await submitShiftExchange("tok-1", FIELDS);

    expect(outcome).toMatchObject({ ok: true, request: { id: CREATED.id } });
    expect(created[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(bodies[0]).toMatchObject({
      counterpart_user_id: COLLEAGUE,
      department_id: "dept-1",
      swap_type: "TEMPORARY",
      source_date: "2026-12-20",
      source_shift_code: "D",
      target_date: "2026-12-22",
      target_shift_code: "N",
      effective_date: null,
      restoration_date: null,
      reason: null,
      co_approver_user_ids: [],
      signature_version: VERSION,
      as_draft: false,
    });
    expect(bodies[0]).not.toHaveProperty("requesting_user_id");
  });

  it("sends the optional days and reason when given", async () => {
    await submitShiftExchange("tok-1", {
      ...FIELDS,
      effectiveDate: "2026-12-20",
      reason: "Family event",
      restorationDate: "2027-01-03",
      swapType: "PERMANENT",
    });
    expect(bodies[0]).toMatchObject({
      swap_type: "PERMANENT",
      effective_date: "2026-12-20",
      restoration_date: "2027-01-03",
      reason: "Family event",
    });
  });

  it("passes the API's reason through for a refusal, without reporting", async () => {
    for (const status of [400, 403, 404, 409]) {
      reply = problem(status, `Refused ${status}`);
      expect(await submitShiftExchange("tok-1", FIELDS)).toEqual({
        ok: false,
        reason: "refused",
        message: `Refused ${status}`,
      });
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 422 to invalid and refuses a bad shape before sending", async () => {
    reply = problem(422);
    expect(await submitShiftExchange("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      await submitShiftExchange("tok-1", { ...FIELDS, sourceShiftCode: "" })
    ).toEqual({ ok: false, reason: "invalid" });
    expect(created).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure with no exchange details", async () => {
    reply = problem(500);
    expect(
      await submitShiftExchange("tok-1", {
        ...FIELDS,
        reason: "Private reason",
      })
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [, context] = vi.mocked(reportError).mock.calls[0] ?? [];
    expect(context).toBe("hr-shift-exchange");
    expect(JSON.stringify(vi.mocked(reportError).mock.calls)).not.toContain(
      "Private reason"
    );
  });
});
