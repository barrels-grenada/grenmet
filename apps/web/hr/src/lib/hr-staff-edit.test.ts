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
  changeEmploymentStatus,
  correctEmployment,
  moveStaff,
  readPosition,
} from "@/lib/hr-staff-edit";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const USER = "44444444-4444-4444-8444-444444444444";
const SUPERVISOR = "66666666-6666-4666-8666-666666666666";
const ORG = "11111111-1111-4111-8111-111111111111";
const URL_PATCH = `http://localhost:8000/api/v1/hr/employment/${USER}`;
const URL_PUT = `http://localhost:8000/api/v1/hr/setup/staff/${USER}`;
const RECORD = {
  user_id: USER,
  email: "ada@example.com",
  name: "Ada Example",
  number: "S-001",
  department_id: "dep-1",
  grade_id: "grade-1",
  mailbox_ready: true,
  email_verified: true,
  employment_ready: true,
  status: "ready",
  employee_number: "E-100",
  employment_type: "FULL_TIME" as const,
  start_date: "2019-03-04",
  continuous_service_date: "2019-03-04",
  probation_end_date: null,
  probation_completed_date: null,
  service_details_source: "Personnel file, 2019",
  supervisor_id: SUPERVISOR,
} as never;

const server = setupServer();
let bodies: unknown[] = [];
let tokens: (string | null)[] = [];
function reply(method: "patch" | "put", url: string, make: () => Response) {
  server.use(
    http[method](url, async ({ request }) => {
      bodies.push(await request.json());
      tokens.push(request.headers.get("authorization"));
      return make();
    })
  );
}
function problem(status: number, detail: string, code = "x") {
  return () => HttpResponse.json({ detail, code, errors: [] }, { status });
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  bodies = [];
  tokens = [];
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

describe("changeEmploymentStatus", () => {
  it("sends only the status for that person with the bearer token", async () => {
    reply("patch", URL_PATCH, () => HttpResponse.json({ id: USER }));
    const outcome = await changeEmploymentStatus("tok-1", USER, "INACTIVE");
    expect(outcome).toEqual({
      ok: true,
      value: { message: "Employment status saved." },
    });
    expect(tokens).toEqual(["Bearer tok-1"]);
    expect(bodies[0]).toEqual({ employment: { status: "INACTIVE" } });
  });

  it("returns the API's reason for a refusal without reporting it", async () => {
    reply("patch", URL_PATCH, problem(403, "Insufficient permission"));
    expect(await changeEmploymentStatus("tok-1", USER, "TERMINATED")).toEqual({
      ok: false,
      reason: "refused",
      message: "Insufficient permission",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("tells a step-up refusal from other 403s", async () => {
    reply("patch", URL_PATCH, problem(403, "Step up", "step_up_required"));
    expect(await changeEmploymentStatus("tok-1", USER, "INACTIVE")).toEqual({
      ok: false,
      reason: "step-up",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure under its own area, with no person's details", async () => {
    reply("patch", URL_PATCH, problem(500, "boom"));
    expect(await changeEmploymentStatus("tok-1", USER, "INACTIVE")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toBe(
      "hr-staff-status-change"
    );
  });
});

describe("moveStaff", () => {
  it("sends only the department, grade and supervisor, so other facts are never overwritten", async () => {
    reply("put", URL_PUT, () => HttpResponse.json({ message: "ok" }));
    const outcome = await moveStaff("tok-1", ORG, RECORD, {
      departmentId: "dep-1",
      gradeId: "grade-2",
    });
    expect(outcome).toEqual({ ok: true, value: { message: "Grade saved." } });
    expect(tokens).toEqual(["Bearer tok-1"]);
    expect(bodies[0]).toEqual({
      organisation_id: ORG,
      department_id: "dep-1",
      grade_id: "grade-2",
      supervisor_id: SUPERVISOR,
    });
  });

  it("clears the supervisor when the department changes", async () => {
    reply("put", URL_PUT, () => HttpResponse.json({ message: "ok" }));
    const outcome = await moveStaff("tok-1", ORG, RECORD, {
      departmentId: "dep-2",
      gradeId: "grade-9",
    });
    expect(outcome).toMatchObject({ ok: true });
    expect(bodies[0]).toMatchObject({
      department_id: "dep-2",
      supervisor_id: null,
    });
  });

  it("returns the API's reason for a 400 and tells step-up apart", async () => {
    reply(
      "put",
      URL_PUT,
      problem(400, "Choose an active grade in this department")
    );
    expect(
      await moveStaff("tok-1", ORG, RECORD, {
        departmentId: "dep-2",
        gradeId: "grade-9",
      })
    ).toEqual({
      ok: false,
      reason: "refused",
      message: "Choose an active grade in this department",
    });
    server.resetHandlers();
    reply("put", URL_PUT, problem(403, "x", "step_up_required"));
    expect(
      await moveStaff("tok-1", ORG, RECORD, {
        departmentId: "dep-2",
        gradeId: "grade-9",
      })
    ).toEqual({ ok: false, reason: "step-up" });
    expect(reportError).not.toHaveBeenCalled();
  });
});

it.each([
  { end_date: "2030-05-06" },
  { end_date: null },
  { position: "Officer" },
])("sends only the correction %j", async (change) => {
  reply("patch", URL_PATCH, () => HttpResponse.json({}));
  expect((await correctEmployment("token", USER, change)).ok).toBe(true);
  expect(bodies).toEqual([{ employment: change }]);
});

it("reads the free position only for this organisation and user", async () => {
  server.use(
    http.get(URL_PATCH, () =>
      HttpResponse.json({
        organisation_id: ORG,
        user_id: USER,
        id: USER,
        department_id: "ops",
        status: "ACTIVE",
        position: "Officer",
      })
    )
  );
  expect(await readPosition("token", ORG, USER)).toBe("Officer");
  expect(await readPosition("token", "other", USER)).toBeUndefined();
});
