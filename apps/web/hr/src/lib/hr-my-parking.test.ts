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
import { loadMyParking } from "@/lib/hr-my-parking";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_READ = "http://localhost:8000/api/v1/hr/parking-permits";
const LIST = { data: [], count: 0, page: 1, size: 20 };

const server = setupServer();
let seen: Request[] = [];
let reply: () => Response = () => HttpResponse.json(LIST);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  server.use(
    http.get(URL_READ, ({ request }) => {
      seen.push(request);
      return reply();
    })
  );
});
afterEach(() => {
  server.resetHandlers();
  seen = [];
  reply = () => HttpResponse.json(LIST);
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function problem(status: number) {
  return () =>
    HttpResponse.json({ detail: "No", code: "x", errors: [] }, { status });
}

describe("loadMyParking", () => {
  it("reads the caller's own applications, one page, with the bearer token", async () => {
    const load = await loadMyParking("tok-1", 3);
    expect(load).toMatchObject({ ok: true });
    const url = new URL(seen[0]?.url ?? "");
    expect(url.searchParams.get("page")).toBe("3");
    expect(url.searchParams.get("size")).toBe("20");
    expect(url.searchParams.has("department_id")).toBe(false);
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
  });

  it("maps 403 to not-granted without reporting", async () => {
    reply = problem(403);
    expect(await loadMyParking("tok-1", 1)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure and never presents it as an empty list", async () => {
    reply = problem(500);
    expect(await loadMyParking("tok-1", 1)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
