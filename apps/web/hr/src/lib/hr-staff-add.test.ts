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
import { addStaffMember } from "@/lib/hr-staff-add";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_ADD = "http://localhost:8000/api/v1/hr/org/staff";
const FIELDS = {
  departmentId: "dep-1",
  email: "new.person@example.com",
  firstName: "New",
  gradeId: "grade-1",
  lastName: "",
  organisationId: "11111111-1111-4111-8111-111111111111",
};
const RESULT = {
  user_id: "22222222-2222-4222-8222-222222222222",
  email: "new.person@example.com",
  account_created: true,
  approved: true,
  department_id: "dep-1",
  grade_id: "grade-1",
  roles_granted: ["staff"],
  roles_already_held: [],
  email_sent: true,
  message: "Staff member added.",
};

const server = setupServer();
let bodies: unknown[] = [];
let tokens: (string | null)[] = [];
function reply(make: () => Response) {
  server.use(
    http.post(URL_ADD, async ({ request }) => {
      bodies.push(await request.json());
      tokens.push(request.headers.get("authorization"));
      return make();
    })
  );
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  bodies = [];
  tokens = [];
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail: string) {
  return () => HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

describe("addStaffMember", () => {
  it("posts the department of the grade and the organisation, with the bearer token and no roles", async () => {
    reply(() => HttpResponse.json(RESULT));
    const outcome = await addStaffMember("tok-1", FIELDS);

    expect(outcome).toMatchObject({ ok: true, result: RESULT });
    expect(tokens).toEqual(["Bearer tok-1"]);
    expect(bodies[0]).toMatchObject({
      email: FIELDS.email,
      organisation_id: FIELDS.organisationId,
      department_id: "dep-1",
      grade_id: "grade-1",
      first_name: "New",
    });
    expect((bodies[0] as { role_ids?: string[] }).role_ids ?? []).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("never sends roles, even when given some: they need a code prompt HR does not have", async () => {
    // Giving roles asks an administrator for a recent code (ADR-0070). Before this app
    // sends any, build the prompt the staff portal has (`useStepUpRetry` in gaa-admin).
    const roles = ["33333333-3333-4333-8333-333333333333"];
    reply(() => HttpResponse.json(RESULT));
    const withRoles = { ...FIELDS, role_ids: roles, roleIds: roles, roles };
    await addStaffMember("tok-1", withRoles);

    expect((bodies[0] as { role_ids?: string[] }).role_ids ?? []).toEqual([]);
  });

  it.each([
    [403, "Permission denied"],
    [404, "Department, grade or role not found"],
    [409, "The account cannot be added as staff"],
  ])(
    "returns the API's reason for a %i without reporting it",
    async (status, detail) => {
      reply(problem(status, detail));
      expect(await addStaffMember("tok-1", FIELDS)).toEqual({
        ok: false,
        reason: "refused",
        message: detail,
      });
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("says invalid for a 422", async () => {
    reply(problem(422, "Validation error"));
    expect(await addStaffMember("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("says invalid for an email the schema rejects, without calling the API", async () => {
    const outcome = await addStaffMember("tok-1", {
      ...FIELDS,
      email: "not-an-email",
    });
    expect(outcome).toEqual({ ok: false, reason: "invalid" });
    expect(reportError).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(0);
  });

  it("reports a server failure under its own area", async () => {
    reply(problem(500, "boom"));
    expect(await addStaffMember("tok-1", FIELDS)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toBe("hr-staff-add");
  });
});
