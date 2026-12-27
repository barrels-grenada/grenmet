import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const reportIncident = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ reportIncident, addLogEntry: vi.fn() }));

import { POST } from "./route";

const params = Promise.resolve({ org: "gaa" });

function post(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request("https://ops.barrels.gd/api/org/gaa/incident", {
    body,
    headers: { host: "ops.barrels.gd", ...headers },
    method: "POST",
  });
}

const json = {
  "content-type": "application/json",
  origin: "https://ops.barrels.gd",
};

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok", userId: "user-a" });
});

describe("POST /api/org/<org>/incident", () => {
  it("refuses another origin", async () => {
    const response = await POST(
      post("{}", { ...json, origin: "https://cap.barrels.gd" }),
      { params }
    );
    expect(response.status).toBe(403);
    expect(reportIncident).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    getSession.mockResolvedValue(null);
    expect((await POST(post("{}", json), { params })).status).toBe(401);
  });

  it("returns to Now through sign-in after an API 401", async () => {
    reportIncident.mockResolvedValue({ kind: "signed-out" });
    const body = new URLSearchParams({ writer: "user-a", title: "Debris" });
    const request = post(body, { origin: json.origin });
    const response = await POST(request, { params });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/gaa");
    expect(response.cookies.get("ops_lost.gaa")).toMatchObject({
      value: "signed-out.post",
      path: "/",
      maxAge: 600,
    });
  });

  it("rejects a missing title with 422 and calls nothing", async () => {
    const response = await POST(
      post(JSON.stringify({ writer: "user-a", title: " " }), json),
      {
        params,
      }
    );
    expect(response.status).toBe(422);
    expect(reportIncident).not.toHaveBeenCalled();
  });

  it("answers 502 for a fault only, never for a refused form", async () => {
    const answer = async (result: object) => {
      reportIncident.mockResolvedValue({ kind: "failed", ...result });
      const body = JSON.stringify({ title: "Debris", writer: "user-a" });
      const response = await POST(post(body, json), { params });
      return [response.status, (await response.json()).message];
    };
    expect(await answer({ message: "Choose a place", refused: true })).toEqual([
      422,
      "Choose a place.",
    ]);
    expect(await answer({ message: "Try again." })).toEqual([
      502,
      "Try again.",
    ]);
    expect(reportIncident).toHaveBeenCalledTimes(2);
  });

  it("opens an incident and answers 201", async () => {
    reportIncident.mockResolvedValue({ kind: "ok", message: "INC-1 is open." });
    const response = await POST(
      post(
        JSON.stringify({
          writer: "user-a",
          title: "Bird strike",
          exercise: true,
        }),
        json
      ),
      { params }
    );
    expect(response.status).toBe(201);
    expect(reportIncident).toHaveBeenCalledWith("tok", "gaa", {
      title: "Bird strike",
      exercise: true,
    });
  });

  it("passes a refusal on as 403", async () => {
    reportIncident.mockResolvedValue({ kind: "forbidden", message: "no" });
    const response = await POST(
      post(JSON.stringify({ writer: "user-a", title: "x" }), json),
      {
        params,
      }
    );
    expect(response.status).toBe(403);
  });

  it("redirects a plain form post back to the Now view with a fixed code", async () => {
    reportIncident.mockResolvedValue({ kind: "ok", message: "INC-1 is open." });
    const response = await POST(
      post(new URLSearchParams({ writer: "user-a", title: "Bird strike" }), {
        origin: "https://ops.barrels.gd",
        "x-forwarded-proto": "https",
      }),
      { params }
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/gaa");
    // Nothing in the address: the outcome rides in a short-lived flash cookie.
    expect(location.search).toBe("");
    const cookie = response.cookies.get("ops_flash");
    expect(cookie?.value).toBe("ok.incident");
    expect(cookie?.maxAge).toBe(20);
    expect(cookie?.path).toBe("/gaa");
    expect(cookie?.sameSite).toBe("lax");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.secure).toBe(true);
  });

  it("marks the flash cookie Secure from the request URL, with no forwarded-proto header", async () => {
    reportIncident.mockResolvedValue({ kind: "ok", message: "ok" });
    const response = await POST(
      post(new URLSearchParams({ writer: "user-a", title: "x" }), {
        origin: "https://ops.barrels.gd",
      }),
      { params }
    );
    expect(response.cookies.get("ops_flash")?.secure).toBe(true);
  });

  it("leaves the flash cookie non-Secure only for a plain-http request outside production", async () => {
    reportIncident.mockResolvedValue({ kind: "ok", message: "ok" });
    const response = await POST(
      new Request("http://localhost:3000/api/org/gaa/incident", {
        body: new URLSearchParams({ writer: "user-a", title: "x" }),
        headers: { host: "localhost:3000", origin: "http://localhost:3000" },
        method: "POST",
      }),
      { params }
    );
    expect(response.status).toBe(303);
    expect(response.cookies.get("ops_flash")?.secure).not.toBe(true);
  });

  it("refuses an oversized JSON body with 413 and calls nothing", async () => {
    const response = await POST(
      post(
        JSON.stringify({
          writer: "user-a",
          title: "x",
          summary: "y".repeat(70_000),
        }),
        json
      ),
      { params }
    );
    expect(response.status).toBe(413);
    expect(reportIncident).not.toHaveBeenCalled();
  });

  it("refuses an oversized body that lies about its length", async () => {
    const big = JSON.stringify({
      writer: "user-a",
      title: "x",
      summary: "y".repeat(70_000),
    });
    const response = await POST(
      post(big, { ...json, "content-length": "10" }),
      { params }
    );
    expect(response.status).toBe(413);
    expect(reportIncident).not.toHaveBeenCalled();
  });

  it("sends an oversized plain form post back with a too-large flash", async () => {
    const response = await POST(
      post(
        new URLSearchParams({
          writer: "user-a",
          title: "x",
          summary: "y".repeat(70_000),
        }),
        {
          origin: "https://ops.barrels.gd",
        }
      ),
      { params }
    );
    expect(response.status).toBe(303);
    expect(response.cookies.get("ops_flash")?.value).toBe("too-large.incident");
    expect(reportIncident).not.toHaveBeenCalled();
  });
});
