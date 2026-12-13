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
  addDepartment,
  departmentCode,
  loadSetupDepartments,
} from "@/lib/hr-setup";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const API = "http://localhost:8000/api/v1/hr";
const ORGANISATION_ID = "11111111-1111-4111-8111-111111111111";
const DEPARTMENT = {
  id: "ops",
  organisation_id: ORGANISATION_ID,
  code: "ops",
  name: "Operations",
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number, detail: string) {
  return HttpResponse.json({ detail, code: "x", errors: [] }, { status });
}

describe("departmentCode", () => {
  it("makes a lower-case code of letters, digits, dashes", () => {
    expect(departmentCode("gaa", "  Air Traffic & Fire  ")).toBe(
      "gaa-air-traffic-fire"
    );
    expect(departmentCode("gaa", "!!!")).toBe("");
  });
});

describe("loadSetupDepartments", () => {
  it("reads the organisation's departments with the bearer token", async () => {
    let seen: Request | undefined;
    server.use(
      http.get(`${API}/setup/departments`, ({ request }) => {
        seen = request;
        return HttpResponse.json([DEPARTMENT]);
      })
    );
    const load = await loadSetupDepartments("tok-1", ORGANISATION_ID);
    expect(load).toEqual({ ok: true, departments: [DEPARTMENT] });
    expect(seen?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(new URL(seen?.url ?? "").searchParams.get("organisation_id")).toBe(
      ORGANISATION_ID
    );
  });

  it("says not-admin on 403 without reporting", async () => {
    server.use(
      http.get(`${API}/setup/departments`, () => problem(403, "Forbidden"))
    );
    expect(await loadSetupDepartments("tok-1", ORGANISATION_ID)).toEqual({
      ok: false,
      reason: "not-admin",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says not-found on 404 without reporting", async () => {
    server.use(
      http.get(`${API}/setup/departments`, () => problem(404, "Not found"))
    );
    expect(await loadSetupDepartments("tok-1", ORGANISATION_ID)).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("is unavailable, and reported, on a server failure", async () => {
    server.use(
      http.get(`${API}/setup/departments`, () => problem(500, "Boom"))
    );
    expect(await loadSetupDepartments("tok-1", ORGANISATION_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("addDepartment", () => {
  it("posts the code made from the name and the approved organisation", async () => {
    let body: unknown;
    server.use(
      http.post(`${API}/departments`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(DEPARTMENT, { status: 201 });
      })
    );
    expect(
      await addDepartment("tok-1", ORGANISATION_ID, "gaa", "Operations")
    ).toEqual({ ok: true, name: "Operations" });
    expect(body).toMatchObject({
      id: "gaa-operations",
      name: "Operations",
      organisation_id: ORGANISATION_ID,
    });
  });

  it("gives two organisations adding the same name different ids", async () => {
    const ids: string[] = [];
    server.use(
      http.post(`${API}/departments`, async ({ request }) => {
        ids.push(((await request.json()) as { id: string }).id);
        return HttpResponse.json(DEPARTMENT, { status: 201 });
      })
    );
    await addDepartment("tok-1", ORGANISATION_ID, "gaa", "Operations");
    await addDepartment("tok-1", ORGANISATION_ID, "gms", "Operations");
    expect(ids).toEqual(["gaa-operations", "gms-operations"]);
  });

  it("refuses a name with no letters or digits before calling the API", async () => {
    expect(await addDepartment("tok-1", ORGANISATION_ID, "gaa", "!!!")).toEqual(
      {
        ok: false,
        reason: "invalid",
      }
    );
  });

  it("passes on the API's reason for a 400 or 403 and does not report it", async () => {
    server.use(
      http.post(`${API}/departments`, () =>
        problem(400, "Department already exists")
      )
    );
    expect(
      await addDepartment("tok-1", ORGANISATION_ID, "gaa", "Operations")
    ).toEqual({
      ok: false,
      reason: "refused",
      message: "Department already exists",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("is unavailable, and reported, on a server failure", async () => {
    server.use(http.post(`${API}/departments`, () => problem(500, "Boom")));
    expect(
      await addDepartment("tok-1", ORGANISATION_ID, "gaa", "Operations")
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledOnce();
  });
});
