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
  createTrainingRecord,
  loadTrainingEmployees,
  loadTrainingRecords,
  loadTrainingRequirements,
} from "@/lib/hr-training";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost:8000/api/v1/hr";
const ORG_ID = "gaa";
const USER_ID = "22222222-2222-4222-8222-222222222222";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number) {
  return HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadTrainingEmployees", () => {
  it("sends organisation, search and paging with the bearer token", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(`${BASE}/training-employees`, ({ request }) => {
        seen = request;
        return HttpResponse.json({
          data: [
            {
              user_id: USER_ID,
              name: "Ada",
              department_id: "ops",
              can_create: true,
            },
          ],
          count: 1,
          page: 2,
          size: 20,
        });
      })
    );
    const load = await loadTrainingEmployees("tok-1", ORG_ID, "ad", 2);
    expect(load.ok).toBe(true);
    const url = new URL(seen?.url ?? "");
    expect(url.searchParams.get("organisation_id")).toBe(ORG_ID);
    expect(url.searchParams.get("search")).toBe("ad");
    expect(url.searchParams.get("page")).toBe("2");
    expect(seen?.headers.get("authorization")).toBe("Bearer tok-1");
  });

  it.each([403, 404])("maps %i to not-granted unreported", async (status) => {
    server.use(http.get(`${BASE}/training-employees`, () => problem(status)));
    expect(await loadTrainingEmployees("t", ORG_ID, "", 1)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports other failures, never an empty list", async () => {
    server.use(http.get(`${BASE}/training-employees`, () => problem(500)));
    expect(await loadTrainingEmployees("t", ORG_ID, "", 1)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("loadTrainingRecords", () => {
  it("asks for one person and the archived flag", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(`${BASE}/training-records`, ({ request }) => {
        seen = request;
        return HttpResponse.json({
          data: [],
          count: 0,
          page: 1,
          size: 100,
          can_create: true,
        });
      })
    );
    const load = await loadTrainingRecords("t", ORG_ID, USER_ID, true);
    expect(load.ok).toBe(true);
    const url = new URL(seen?.url ?? "");
    expect(url.searchParams.get("user_id")).toBe(USER_ID);
    expect(url.searchParams.get("include_archived")).toBe("true");
  });
});

describe("loadTrainingRequirements", () => {
  function row(index: number) {
    return {
      can_remove: false,
      course_name: `Course ${index}`,
      department_id: `d${index}`,
      department_name: `Department ${index}`,
      id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
      organisation_id: ORG_ID,
      position: null,
      valid_months: null,
    };
  }

  function serve(count: number, failing = 0) {
    server.use(
      http.get(`${BASE}/training-requirements`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        const page = Number(query.get("page"));
        const size = Number(query.get("size"));
        if (page === failing) {
          return problem(503);
        }
        const start = (page - 1) * size;
        return HttpResponse.json({
          count,
          data: Array.from(
            { length: Math.max(0, Math.min(size, count - start)) },
            (_, index) => row(start + index)
          ),
          departments: [],
          page,
          size,
        });
      })
    );
  }

  it("reads every page", async () => {
    serve(1203);
    const load = await loadTrainingRequirements("t", ORG_ID);
    expect(load.ok && load.value.data.length).toBe(1203);
    expect(load.ok && load.value.data.at(-1)?.department_id).toBe("d1202");
  });

  it("fails as a whole when one page fails", async () => {
    serve(1203, 3);
    expect(await loadTrainingRequirements("t", ORG_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("createTrainingRecord", () => {
  const input = {
    organisation_id: ORG_ID,
    user_id: USER_ID,
    course_name: "Fire safety",
    provider: "GAA",
    completed_on: "2026-12-01",
    result: "completed",
    expires_on: null,
    notes: null,
  };

  it("rejects a body the schema refuses without calling the API", async () => {
    expect(
      await createTrainingRecord("t", { ...input, result: "passed" })
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("returns the API's own sentence for a refusal, unreported", async () => {
    server.use(
      http.post(`${BASE}/training-records`, () =>
        HttpResponse.json(
          { detail: "Outside your department", code: "x", errors: [] },
          { status: 403 }
        )
      )
    );
    expect(await createTrainingRecord("t", input)).toEqual({
      ok: false,
      reason: "refused",
      message: "Outside your department",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure", async () => {
    server.use(http.post(`${BASE}/training-records`, () => problem(500)));
    expect(await createTrainingRecord("t", input)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});
