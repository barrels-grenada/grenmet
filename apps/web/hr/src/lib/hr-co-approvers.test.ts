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
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const SELF = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "66666666-6666-4666-8666-666666666666";
const URL_MEMBERS = "http://localhost:8000/api/v1/hr/departments/:id/members";

function member(userId: string, fullName: string) {
  return {
    user_id: userId,
    username: `user-${userId.slice(0, 4)}`,
    first_name: "First",
    last_name: "Last",
    full_name: fullName,
    roster_name: null,
    employee_number: "E-100",
    position: "Forecaster",
    grade: null,
    employment_status: "ACTIVE",
  };
}

const server = setupServer();
let seen: Request[] = [];
let ids: string[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  seen = [];
  ids = [];
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function reply(response: () => Response) {
  server.use(
    http.get(URL_MEMBERS, ({ request, params }) => {
      seen.push(request);
      ids.push(String(params.id));
      return response();
    })
  );
}

function problem(status: number) {
  return () =>
    HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadCoApproverChoices", () => {
  it("lists the department's members without the person, with only an ID and a name", async () => {
    reply(() =>
      HttpResponse.json({
        data: [member(SELF, "Me Myself"), member(COLLEAGUE, "Ann Example")],
        count: 2,
      })
    );
    const load = await loadCoApproverChoices("tok-1", "dept-1", SELF);

    expect(load).toEqual({
      ok: true,
      choices: [{ name: "Ann Example", userId: COLLEAGUE }],
    });
    expect(ids).toEqual(["dept-1"]);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(JSON.stringify(load)).not.toContain("E-100");
  });

  it("falls back to first and last name when the full name is blank", async () => {
    reply(() =>
      HttpResponse.json({ data: [member(COLLEAGUE, " ")], count: 1 })
    );
    expect(await loadCoApproverChoices("tok-1", "dept-1", SELF)).toEqual({
      ok: true,
      choices: [{ name: "First Last", userId: COLLEAGUE }],
    });
  });

  it("treats a refusal as not granted, without reporting", async () => {
    for (const status of [403, 404]) {
      reply(problem(status));
      expect(await loadCoApproverChoices("tok-1", "dept-1", SELF)).toEqual({
        ok: false,
        reason: "not-granted",
      });
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports any other failure without names", async () => {
    reply(problem(500));
    expect(await loadCoApproverChoices("tok-1", "dept-1", SELF)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-co-approvers"
    );
  });
});
