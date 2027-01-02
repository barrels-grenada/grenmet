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
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_STAFFING = "http://localhost:8000/api/v1/hr/status-reports/staffing";
const PERSON = "22222222-2222-4222-8222-222222222222";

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

const server = setupServer();
let seen: URL[] = [];
let staffingReply: () => Response = () => HttpResponse.json(STAFFING);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(URL_STAFFING, ({ request }) => {
      seen.push(new URL(request.url));
      return staffingReply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  seen = [];
  staffingReply = () => HttpResponse.json(STAFFING);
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
