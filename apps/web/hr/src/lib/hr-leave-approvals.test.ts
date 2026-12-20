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
import { decideLeave, loadLeaveApprovals } from "@/lib/hr-leave-approvals";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1";
const URL_INBOX = `${API}/hr/workflows/instances/inbox`;
const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const INSTANCE = "33333333-3333-4333-8333-333333333333";
const STEP = "44444444-4444-4444-8444-444444444444";
const URL_ACTION = `${API}/hr/workflows/instances/${INSTANCE}/actions`;

function item(overrides: Record<string, unknown>) {
  return {
    instance_id: INSTANCE,
    workflow_type: "LEAVE_REQUEST",
    entity_type: "leave_request",
    entity_id: "55555555-5555-4555-8555-555555555555",
    department_id: "dept-1",
    requested_by_user_id: "22222222-2222-4222-8222-222222222222",
    requester_name: "Test Person",
    submitted_at: "2026-12-10T10:00:00Z",
    current_step_order: 1,
    step_is_named: false,
    step_id: STEP,
    organisation_id: ORG,
    department_name: "Operations",
    leave_type: "VACATION",
    starts_on: "2026-12-21",
    ends_on: "2026-12-24",
    days: "4",
    ...overrides,
  };
}

const server = setupServer();
let inboxReply: () => Response = () =>
  HttpResponse.json({ data: [], count: 0 });
let actions: unknown[] = [];
let actionReply: () => Response = () => HttpResponse.json({}, { status: 500 });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(URL_INBOX, () => inboxReply()),
    http.post(URL_ACTION, async ({ request }) => {
      actions.push(await request.json());
      return actionReply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  actions = [];
  inboxReply = () => HttpResponse.json({ data: [], count: 0 });
  actionReply = () => HttpResponse.json({}, { status: 500 });
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail = "No") {
  return () => HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

describe("loadLeaveApprovals", () => {
  it("keeps only this organisation's leave requests, oldest first", async () => {
    const older = item({
      instance_id: "66666666-6666-4666-8666-666666666666",
      submitted_at: "2026-12-01T10:00:00Z",
    });
    inboxReply = () =>
      HttpResponse.json({
        count: 5,
        data: [
          item({}),
          older,
          item({ organisation_id: OTHER_ORG }),
          item({ organisation_id: null }),
          item({ workflow_type: "SHIFT_SWAP" }),
        ],
      });
    const load = await loadLeaveApprovals("tok-1", ORG);
    expect(load.ok && load.items.map((i) => i.instance_id)).toEqual([
      older.instance_id,
      INSTANCE,
    ]);
  });

  it("answers not-granted without reporting when the API refuses", async () => {
    inboxReply = problem(403);
    expect(await loadLeaveApprovals("tok-1", ORG)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports any other failure and never shows it as empty", async () => {
    inboxReply = problem(500);
    expect(await loadLeaveApprovals("tok-1", ORG)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("decideLeave", () => {
  it("posts the action with the inbox's step", async () => {
    actionReply = () => HttpResponse.json(workflowInstance());
    const outcome = await decideLeave(
      "tok-1",
      { instance_id: INSTANCE, step_id: STEP },
      "REJECT"
    );
    expect(outcome).toEqual({ ok: true });
    expect(actions).toEqual([{ action: "REJECT", step_id: STEP }]);
  });

  it("passes on the API's refusal in its own words, unreported", async () => {
    actionReply = problem(403, "Not allowed to perform this workflow action");
    expect(
      await decideLeave(
        "tok-1",
        { instance_id: INSTANCE, step_id: STEP },
        "APPROVE"
      )
    ).toEqual({
      ok: false,
      reason: "refused",
      message: "Not allowed to perform this workflow action",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure", async () => {
    actionReply = problem(500);
    expect(
      await decideLeave(
        "tok-1",
        { instance_id: INSTANCE, step_id: STEP },
        "APPROVE"
      )
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

function workflowInstance() {
  return {
    id: INSTANCE,
    workflow_template_id: "77777777-7777-4777-8777-777777777777",
    workflow_type: "LEAVE_REQUEST",
    entity_type: "leave_request",
    entity_id: "55555555-5555-4555-8555-555555555555",
    department_id: "dept-1",
    requested_by_user_id: "22222222-2222-4222-8222-222222222222",
    status: "APPROVED",
    current_step_order: 1,
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-11T10:00:00Z",
  };
}
