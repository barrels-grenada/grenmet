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
import { loadMyDocuments } from "@/lib/hr-my-documents";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const URL_READ = "http://localhost:8000/api/v1/hr/documents";
const ORGANISATION_ID = "11111111-1111-4111-8111-111111111111";
const LIST = { can_upload: false, data: [], count: 0, page: 1, size: 50 };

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

describe("loadMyDocuments", () => {
  it("reads the caller's own records with the bearer token", async () => {
    const load = await loadMyDocuments("tok-1", ORGANISATION_ID);
    expect(load).toMatchObject({ ok: true });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok-1");
    expect(
      new URL(seen[0]?.url ?? "").searchParams.get("organisation_id")
    ).toBe(ORGANISATION_ID);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("maps 403 to not-granted without reporting", async () => {
    reply = problem(403);
    expect(await loadMyDocuments("tok-1", ORGANISATION_ID)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure and never presents it as an empty list", async () => {
    reply = problem(500);
    expect(await loadMyDocuments("tok-1", ORGANISATION_ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
