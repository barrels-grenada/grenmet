import { AuthApiError } from "@barrelsgd/auth";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ cookie: vi.fn(), exchange: vi.fn() }));
vi.mock("@/lib/server-session", () => ({
  exchangeSessionForAccessToken: session.exchange,
  readSessionCookie: session.cookie,
}));

import { proxy } from "@/proxy";
import { DELETE, GET, POST } from "./route";

const ORIGIN = "https://ops.barrels.gd";
const ADA = { email: "ada@gaa.example", full_name: "Ada Joseph", id: "ada" };
const api = vi.fn();

function call(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string
) {
  return new NextRequest(`${ORIGIN}${path}`, {
    body,
    headers: { host: "ops.barrels.gd", ...headers },
    method,
  });
}
const write = (headers: Record<string, string> = {}, body = '{"a":1}') =>
  call(
    "POST",
    "/api/v1/stores/requisitions",
    {
      "content-type": "application/json",
      origin: ORIGIN,
      "x-page-account": "ada",
      ...headers,
    },
    body
  );

beforeEach(() => {
  api
    .mockReset()
    .mockImplementation(async () =>
      Response.json(
        { ok: true },
        { headers: { "set-cookie": "x=1" }, status: 201 }
      )
    );
  vi.stubGlobal("fetch", api);
  session.cookie.mockResolvedValue("secret");
  session.exchange.mockReset().mockResolvedValue({
    access_token: "ada-token",
    user: ADA,
  });
  return () => vi.unstubAllGlobals();
});

it("sends a read on with the person's token and without the cookie", async () => {
  const response = await GET(
    call("GET", "/api/v1/transport/admin/runs?day=2026-12-30", {
      cookie: "ops_session=secret",
      "x-barrels-organisation": "gaa",
      "x-forwarded-for": "1.2.3.4",
    })
  );
  const [url, init] = api.mock.calls[0] ?? [];
  expect(new URL(url).pathname).toBe("/api/v1/transport/admin/runs");
  expect(new URL(url).search).toBe("?day=2026-12-30");
  expect([...new Headers(init.headers).keys()]).toEqual([
    "accept",
    "authorization",
  ]);
  expect(init.redirect).toBe("manual");
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
});

it("counts a read by the clock as no activity", async () => {
  await GET(
    call("GET", "/api/v1/transport/admin/runs", { "x-background-request": "1" })
  );
  expect(session.exchange).toHaveBeenCalledWith("secret", true);
});

it.each([
  ["/api/v1/stores/stock-movements", "booking-1"],
  ["/api/v1/stores/requisitions/req-1/deliver", "booking-1"],
  ["/api/v1/stores/requisitions", null],
])("sends the key of a booking on, and no other: %s", async (path, key) => {
  api.mockResolvedValue(
    Response.json({}, { headers: { "Idempotency-Replayed": "true" } })
  );
  const response = await POST(
    call(
      "POST",
      path,
      {
        "content-type": "application/json",
        "idempotency-key": "booking-1",
        origin: ORIGIN,
        "x-page-account": "ada",
      },
      "{}"
    )
  );
  const [, init] = api.mock.calls[0] ?? [];
  expect(new Headers(init.headers).get("idempotency-key")).toBe(key);
  expect(response.headers.get("idempotency-replayed")).toBe("true");
});

it("sends a save of the person who opened the page", async () => {
  await POST(write());
  const [, init] = api.mock.calls[0] ?? [];
  expect(init).toMatchObject({ body: '{"a":1}', method: "POST" });
  expect(new Headers(init.headers).get("authorization")).toBe(
    "Bearer ada-token"
  );
});

it.each([
  ["somebody else opened the page", { "x-page-account": "ben" }, 412],
  ["the page does not say who opened it", { "x-page-account": "" }, 412],
  ["it comes from another site", { origin: "https://hr.barrels.gd" }, 403],
])("saves nothing when %s", async (_, headers, status) => {
  const response = await POST(write(headers));
  expect(response.status).toBe(status);
  expect(api).not.toHaveBeenCalled();
});

it("names who is signed in now, and no secret", async () => {
  const response = await POST(write({ "x-page-account": "ben" }));
  expect(await response.json()).toEqual({
    detail:
      "Nothing was saved: Ada Joseph is signed in now, and somebody else opened this page. Reload the page to go on as Ada Joseph.",
  });
});

it("does not give a board that somebody else opened the rights of who is signed in", async () => {
  const response = await GET(
    call("GET", "/api/v1/transport/admin/runs", {
      "x-background-request": "1",
      "x-page-account": "ben",
    })
  );
  expect(response.status).toBe(412);
  expect(api).not.toHaveBeenCalled();
});

it("says signed out to a save without a body, past the proxy", async () => {
  session.cookie.mockResolvedValue(undefined);
  const request = call("POST", "/api/v1/stores/requisitions/9f0c/submit", {
    origin: ORIGIN,
    "x-page-account": "ada",
  });
  // The proxy lets it through to the route, which answers.
  expect(proxy(request).headers.get("x-middleware-next")).toBe("1");
  const response = await POST(request);
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ detail: "Sign in to go on." });
  expect(api).not.toHaveBeenCalled();
});

it("saves nothing that is too long", async () => {
  const response = await POST(write({}, "x".repeat(64 * 1024 + 1)));
  expect(response.status).toBe(413);
  expect(api).not.toHaveBeenCalled();
});

it("passes on nothing outside the services", async () => {
  for (const path of ["/api/v1/users", "/api/v1/hr/employees"]) {
    expect((await GET(call("GET", path))).status).toBe(404);
  }
  expect(session.exchange).not.toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
});

it.each([
  [401, "session_locked"],
  [403, undefined],
])("says why the sign-in was refused (%i)", async (status, code) => {
  session.exchange.mockRejectedValue(
    new AuthApiError(status, "Not now", [], code)
  );
  const response = await DELETE(
    call("DELETE", "/api/v1/transport/timetable/trips/1", { origin: ORIGIN })
  );
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ detail: "Not now" });
  expect(api).not.toHaveBeenCalled();
});

it("answers 401 without a session", async () => {
  session.cookie.mockResolvedValue(null);
  const response = await GET(call("GET", "/api/v1/transport/admin/runs"));
  expect(response.status).toBe(401);
});

it("does not claim to know how a save ended without an answer", async () => {
  api.mockRejectedValue(new TypeError("fetch failed"));
  expect((await POST(write())).status).toBe(504);
});
