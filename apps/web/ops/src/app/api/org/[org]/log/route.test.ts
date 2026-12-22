import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));

import { POST } from "./route";

const params = Promise.resolve({ org: "gaa" });
const fields = { name: " Duty ", edit_rule: "append_only" };
const fetchMock = vi.fn();
const stamp = "2026-01-01T00:00:00Z";
const endpoint = new URL("/api/org/gaa/log", window.location.origin);

function post(body: BodyInit, json = false, origin = endpoint.origin) {
  return POST(
    new Request(endpoint.href, {
      body,
      headers: {
        host: endpoint.host,
        origin,
        "x-forwarded-proto": endpoint.protocol.slice(0, -1),
        ...(json ? { "content-type": "application/json" } : {}),
      },
      method: "POST",
    }),
    { params }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u1" });
  fetchMock.mockResolvedValueOnce(
    Response.json([
      {
        membership_id: "m1",
        joined_at: stamp,
        role: "member",
        status: "active",
        organisation: {
          id: "org-1",
          name: "Airport",
          slug: "gaa",
          kind: "client",
          status: "active",
        },
      },
    ])
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST .../log", () => {
  it("checks origin and session before any API call", async () => {
    expect((await post("{}", true, "null")).status).toBe(403);
    getSession.mockResolvedValue(null);
    expect((await post("{}", true)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { ...fields, name: " " },
    { ...fields, name: "x".repeat(81) },
    { ...fields, edit_rule: "locked" },
  ])("rejects invalid fields before calling the API (%j)", async (body) => {
    expect((await post(JSON.stringify(body), true)).status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a refusal for a reader without a grant", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    const response = await post(JSON.stringify(fields), true);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ kind: "forbidden" });
  });

  it("sends a refused plain post back to the open form", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { detail: "A log with this name already exists" },
        { status: 409 }
      )
    );
    const response = await post(new URLSearchParams(fields));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${endpoint.origin}/gaa/log?start=1`
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("conflict.log");
  });

  it("explains a name conflict to a JSON caller", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    const response = await post(JSON.stringify(fields), true);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "conflict",
      message: "A log already has that name. Choose another name.",
    });
  });

  it("starts a log for the organisation and opens its id", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          id: "olg_2",
          name: "Duty",
          edit_rule: "append_only",
          description: null,
          edit_window_minutes: null,
          automatic_entries: true,
          archived_at: null,
          created_at: stamp,
          updated_at: stamp,
        },
        { status: 201 }
      )
    );
    const response = await post(new URLSearchParams(fields));
    const request = fetchMock.mock.calls[1]?.[0] as Request;
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe("/api/v1/opslog/org/logs");
    expect(request.headers.get("authorization")).toBe("Bearer tok");
    expect(request.headers.get("x-barrels-organisation")).toBe("org-1");
    expect(await request.json()).toEqual({ ...fields, name: "Duty" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${endpoint.origin}/gaa/log?log=olg_2`
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.log");
  });
});
