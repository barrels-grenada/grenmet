import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

type Post = (
  request: Request,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>;

const routes = Object.entries(
  import.meta.glob<{ POST?: Post }>("./**/route.ts", { eager: true })
).flatMap(([path, { POST }]) => (POST ? [{ path, POST }] : []));

const ORIGIN = "https://ops.barrels.gd";
const params = Promise.resolve({
  change: "stage",
  id: "x_1",
  logId: "olg_1",
  org: "gaa",
  programme: "safety",
});
const api = vi.fn();

function post(body: Record<string, string>, json: boolean) {
  return new Request(`${ORIGIN}/api/org/gaa/any`, {
    body: json ? JSON.stringify(body) : new URLSearchParams(body),
    headers: {
      host: "ops.barrels.gd",
      origin: ORIGIN,
      ...(json ? { "content-type": "application/json" } : {}),
    },
    method: "POST",
  });
}

beforeEach(() => {
  api.mockReset();
  vi.stubGlobal("fetch", api);
  getSession.mockResolvedValue({ accessToken: "tok", userId: "user-a" });
  return () => vi.unstubAllGlobals();
});

it("finds the write routes", () => {
  expect(routes.length).toBeGreaterThanOrEqual(21);
});

describe.each(routes)("$path", ({ POST }) => {
  it.each([true, false])(
    "asks FastAPI for nothing when somebody else opened the form (script: %s)",
    async (json) => {
      const response = await POST(post({ writer: "user-b" }, json), { params });
      expect(api).not.toHaveBeenCalled();
      if (json) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ kind: "other-person" });
      }
    }
  );

  it.each([true, false])(
    "asks FastAPI for nothing when the form does not say who opened it (script: %s)",
    async (json) => {
      const response = await POST(post({}, json), { params });
      expect(api).not.toHaveBeenCalled();
      if (json) {
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          message: expect.stringContaining("did not say who opened it"),
        });
      }
    }
  );
});
