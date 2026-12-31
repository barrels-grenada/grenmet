import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.fn();
const exchangeSessionForAccessToken = vi.fn();

vi.mock("server-only", () => ({}));
const mode = vi.hoisted(() => ({ nodeEnv: "test" }));
vi.mock("@/lib/env", () => ({
  env: {
    get NODE_ENV() {
      return mode.nodeEnv;
    },
    NEXT_PUBLIC_SENTRY_DSN: undefined,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: undefined,
  },
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://fastapi.test",
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server-session", async () => ({
  clearSessionCookieOnResponse,
  exchangeSessionForAccessToken: (...args: unknown[]) =>
    exchangeSessionForAccessToken(...args),
  isAuthApiError: (await import("@barrelsgd/auth")).isAuthApiError,
  readSessionCookie: () => readSessionCookie(),
}));

import { AuthApiError } from "@barrelsgd/auth";
import { reportError } from "@/lib/report-error";
import { DELETE, GET, PATCH, POST } from "./route";

const POLICY = "content-security-policy-report-only";
const NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function signedIn(fetcher: ReturnType<typeof vi.fn>) {
  readSessionCookie.mockResolvedValue("session-token");
  exchangeSessionForAccessToken.mockResolvedValue({ access_token: "access-1" });
  vi.stubGlobal("fetch", fetcher);
}

interface TestRequestInit {
  body?: string;
  headers?: Record<string, string>;
  method?: string;
}

/** Headers a browser sends from this app's own pages. */
const SAME_ORIGIN = {
  host: "admin.test",
  origin: "http://admin.test",
  "x-forwarded-proto": "http",
};

function request(path: string, init: TestRequestInit = {}) {
  return new NextRequest(`http://admin.test${path}`, {
    ...init,
    headers: {
      cookie: "admin_session=session-token",
      ...SAME_ORIGIN,
      ...init.headers,
    },
  });
}

describe("API proxy route: a session that cannot be used", () => {
  it.each([
    ["session_locked", 0],
    ["session_expired", 1],
  ])("%s at the exchange clears the cookie %i times", async (code, times) => {
    signedIn(vi.fn());
    exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(401, "Refused.", [], code)
    );
    const response = await GET(request("/api/v1/hr/roster"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code, detail: "Refused." });
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(times);
  });

  it.each([
    ["session_locked", 0],
    ["session_expired", 1],
  ])("%s from the API clears the cookie %i times", async (code, times) => {
    signedIn(
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ code, detail: "Refused." }, { status: 401 })
        )
    );
    const response = await GET(request("/api/v1/hr/roster"));
    expect(await response.json()).toMatchObject({ code });
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(times);
  });
});

describe("API proxy route: normal module calls", () => {
  it("forwards a GET to the fixed base with the bearer token and query", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    const response = await GET(request("/api/v1/hr/roster?week=45"));

    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe("http://fastapi.test/api/v1/hr/roster?week=45");
    expect(init).toMatchObject({ method: "GET", cache: "no-store" });
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer access-1"
    );
  });

  it("forwards a POST body to a module path", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ id: 1 }, { status: 201 }));
    signedIn(fetcher);

    const response = await POST(
      request("/api/v1/cap/alerts", {
        method: "POST",
        body: JSON.stringify({ title: "Wind" }),
        headers: {
          "content-type": "application/json",
          cookie: "admin_session=session-token",
        },
      })
    );

    expect(response.status).toBe(201);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe("http://fastapi.test/api/v1/cap/alerts");
    expect(init.method).toBe("POST");
    expect(new TextDecoder().decode(init.body)).toBe('{"title":"Wind"}');
  });
});

describe("API proxy route: the session gives no token", () => {
  const press = () =>
    POST(request("/api/v1/janitorial/contractors", { method: "POST" }));

  function refused(status: number, detail: string) {
    const fetcher = vi.fn();
    readSessionCookie.mockResolvedValue("session-token");
    exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(status, detail)
    );
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  }

  it.each([
    "Sign in again with your authenticator or recovery code before using privileged staff tools",
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)",
  ])("says that two-step sign-in is missing: %s", async (detail) => {
    const fetcher = refused(403, detail);
    const response = await press();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ detail });
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Nothing was sent on, the person stays signed in, and it is no fault of ours.
    expect(fetcher).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    [403, "Something else"],
    [500, "Sign in again with your authenticator"],
    [429, "Too many requests"],
  ])("keeps any other failure a 503: %i %s", async (status, detail) => {
    const fetcher = refused(status, detail);
    expect((await press()).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("ends a session that is over", async () => {
    refused(401, "Invalid session");
    expect((await press()).status).toBe(401);
    expect(clearSessionCookieOnResponse).toHaveBeenCalledOnce();
  });
});

describe("API proxy route: forwarded request headers", () => {
  it("passes only the allow-listed headers and the bearer token", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    await GET(
      request("/api/v1/hr/roster", {
        headers: {
          accept: "application/json",
          "accept-language": "en",
          authorization: "Bearer caller-supplied",
          "idempotency-key": "booking-1",
          "x-forwarded-for": "203.0.113.9",
          "x-barrels-organisation": "org-1",
          "x-forwarded-host": "evil.example",
          "x-request-id": "req-1",
          "x-steer": "elsewhere",
        },
      })
    );

    const [, init] = fetcher.mock.calls[0] ?? [];
    const sent = new Headers(init.headers);
    expect(Object.fromEntries(sent.entries())).toEqual({
      accept: "application/json",
      "accept-language": "en",
      authorization: "Bearer access-1",
      "x-request-id": "req-1",
    });
    expect(sent.get("cookie")).toBeNull();
  });

  it.each([
    "/api/v1/stores/stock-movements",
    "/api/v1/stores/requisitions/req-1/deliver",
  ])("forwards the booking key for %s", async (path) => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({}, { headers: { "Idempotency-Replayed": "true" } })
      );
    signedIn(fetcher);

    const response = await POST(
      request(path, {
        method: "POST",
        headers: { "Idempotency-Key": "booking-1" },
      })
    );

    const [, init] = fetcher.mock.calls[0] ?? [];
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe("booking-1");
    expect(response.headers.get("Idempotency-Replayed")).toBe("true");
  });

  it("forwards the organisation header for aviation warnings only", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    await GET(
      request("/api/v1/aviationmet/org/warnings", {
        headers: { "x-barrels-organisation": "org-1" },
      })
    );
    await GET(
      request("/api/v1/hr/roster", {
        headers: { "x-barrels-organisation": "org-1" },
      })
    );

    const first = new Headers(fetcher.mock.calls[0]?.[1].headers);
    const second = new Headers(fetcher.mock.calls[1]?.[1].headers);
    expect(first.get("x-barrels-organisation")).toBe("org-1");
    expect(second.get("x-barrels-organisation")).toBeNull();
  });

  it("forwards the organisation header for forecast verification (#4102)", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    await GET(
      request("/api/v1/forecast-verification/org/mbia", {
        headers: { "x-barrels-organisation": "org-1" },
      })
    );

    const sent = new Headers(fetcher.mock.calls[0]?.[1].headers);
    expect(sent.get("x-barrels-organisation")).toBe("org-1");
  });

  it.each([
    "/api/v1/aviationmet/../hr/roster",
    "/api/v1/aviationmet/%2e%2e/hr/roster",
    "/api/v1/aviationmetx/org/warnings",
    "/api/v1/aviationmet%2Forg/warnings",
    "/api/v1/forecast-verification/../hr/roster",
    "/api/v1/forecast-verification/%2e%2e/hr/roster",
    "/api/v1/forecast-verificationx/org/mbia",
  ])("never sends the organisation header on %s", async (path) => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    await GET(
      request(path, { headers: { "x-barrels-organisation": "org-1" } })
    );

    for (const call of fetcher.mock.calls) {
      expect(
        new Headers(call[1].headers).get("x-barrels-organisation")
      ).toBeNull();
    }
  });

  it("keeps the content type on a write", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ id: 1 }));
    signedIn(fetcher);

    await POST(
      request("/api/v1/cap/alerts", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      })
    );

    const [, init] = fetcher.mock.calls[0] ?? [];
    expect(new Headers(init.headers).get("content-type")).toBe(
      "application/json"
    );
  });
});

describe("API proxy route: origin check on writes", () => {
  it.each([
    ["another site", { origin: "https://evil.example" }],
    ["a sibling host", { origin: "https://other.barrels.gd" }],
    ["no Origin header", { origin: "" }],
  ])(
    "answers 403 to a POST from %s without reading the session",
    async (_label, headers) => {
      const fetcher = vi.fn();
      signedIn(fetcher);
      const base = request("/api/v1/hr/leave", { method: "POST", body: "{}" });
      const forged = new Headers(base.headers);
      if (headers.origin) {
        forged.set("origin", headers.origin);
      } else {
        forged.delete("origin");
      }

      const response = await POST(
        new NextRequest(base.url, {
          method: "POST",
          body: "{}",
          headers: forged,
        })
      );

      expect(response.status).toBe(403);
      expect(fetcher).not.toHaveBeenCalled();
      expect(readSessionCookie).not.toHaveBeenCalled();
    }
  );

  it("refuses a cross-site DELETE and PATCH too", async () => {
    const fetcher = vi.fn();
    signedIn(fetcher);

    for (const [handler, method] of [
      [DELETE, "DELETE"],
      [PATCH, "PATCH"],
    ] as const) {
      const response = await handler(
        request("/api/v1/hr/leave/1", {
          method,
          headers: { origin: "https://evil.example" },
        })
      );
      expect(response.status).toBe(403);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("lets a read through without an Origin header", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);
    const base = request("/api/v1/hr/roster");
    const headers = new Headers(base.headers);
    headers.delete("origin");

    const response = await GET(new NextRequest(base.url, { headers }));

    expect(response.status).toBe(200);
  });
});

describe("API proxy route: refused paths", () => {
  it.each([
    ["traversal", "/api/v1/%2e%2e%2fadmin"],
    ["encoded slash", "/api/v1%2Fadmin"],
    ["double slash", "/api//evil.example/x"],
    ["host switch", "/api/http:%2F%2Fevil.example"],
    ["host switch with @", "/api/%40evil.example"],
  ])(
    "answers 400 for %s without contacting FastAPI or reading the session",
    async (_label, path) => {
      const fetcher = vi.fn();
      signedIn(fetcher);

      const response = await GET(request(path));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        detail: "Invalid request path.",
      });
      expect(fetcher).not.toHaveBeenCalled();
      expect(readSessionCookie).not.toHaveBeenCalled();
    }
  );

  it("refuses a bad path before the session check for every method", async () => {
    const fetcher = vi.fn();
    signedIn(fetcher);

    for (const handler of [DELETE, PATCH]) {
      const response = await handler(
        request("/api/v1/%2e%2e%2fadmin", {
          method: handler === DELETE ? "DELETE" : "PATCH",
        })
      );
      expect(response.status).toBe(400);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

const LIMIT_BYTES = 26 * 1024 * 1024;

function streamedRequest(path: string, chunks: number, chunkBytes: number) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === chunks) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new Uint8Array(chunkBytes));
    },
  });
  return new NextRequest(`http://admin.test${path}`, {
    body,
    duplex: "half",
    headers: {
      cookie: "admin_session=session-token",
      ...SAME_ORIGIN,
      "content-type": "application/octet-stream",
    },
    method: "POST",
  } as ConstructorParameters<typeof NextRequest>[1]);
}

describe("API proxy route: request body limit", () => {
  it("passes a body under the limit through", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    const response = await POST(
      request("/api/v1/example/documents", {
        body: "x".repeat(1024),
        method: "POST",
      })
    );

    expect(response.status).toBe(200);
    const [, init] = fetcher.mock.calls[0] ?? [];
    expect((init.body as ArrayBuffer).byteLength).toBe(1024);
  });

  it("answers 413 with no-store when Content-Length is over the limit", async () => {
    const fetcher = vi.fn();
    signedIn(fetcher);

    const response = await POST(
      request("/api/v1/example/documents", {
        body: "x",
        headers: { "content-length": String(LIMIT_BYTES + 1) },
        method: "POST",
      })
    );

    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      detail: "The request is too large.",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("bounds a streamed body that has no Content-Length", async () => {
    const fetcher = vi.fn();
    signedIn(fetcher);

    const response = await POST(
      streamedRequest("/api/v1/example/documents", 27, 1024 * 1024)
    );

    expect(response.status).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("passes a streamed body under the limit through", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);

    const response = await POST(
      streamedRequest("/api/v1/example/documents", 3, 1024 * 1024)
    );

    expect(response.status).toBe(200);
    const [, init] = fetcher.mock.calls[0] ?? [];
    expect((init.body as ArrayBuffer).byteLength).toBe(3 * 1024 * 1024);
  });
});

describe("API proxy route: response caching", () => {
  it("marks a response with no Cache-Control as private, no-store", async () => {
    signedIn(vi.fn().mockResolvedValue(Response.json({ id: "u1" })));

    const response = await GET(request("/api/v1/users/me"));

    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("keeps a Cache-Control the upstream set", async () => {
    signedIn(
      vi.fn().mockResolvedValue(
        new Response("{}", {
          headers: { "cache-control": "public, max-age=60" },
        })
      )
    );

    const response = await GET(request("/api/v1/apps/public"));

    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("passes a redirect through without following it", async () => {
    signedIn(
      vi
        .fn()
        .mockResolvedValue(Response.redirect("https://storage.test/p.jpg", 307))
    );

    const response = await GET(request("/api/v1/users/me/photo"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://storage.test/p.jpg");
  });
});

describe("API proxy route: policy on files the API sends (#2351)", () => {
  async function answer(body: string, contentType: string, upstream = {}) {
    mode.nodeEnv = "production";
    signedIn(
      vi.fn().mockResolvedValue(
        new Response(body, {
          headers: { "content-type": contentType, ...upstream },
        })
      )
    );
    return await GET(request("/api/v1/hr/files/x"));
  }

  afterEach(() => {
    mode.nodeEnv = "test";
  });

  it.each([
    ["HTML", "<script>alert(1)</script>", "text/html"],
    [
      "SVG",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
      "image/svg+xml",
    ],
  ])(
    "puts the app's nonce policy on an %s answer",
    async (_name, body, type) => {
      const response = await answer(body, type);
      const policy = response.headers.get(POLICY) ?? "";
      expect(policy).toContain("frame-ancestors 'self'");
      expect(policy).toContain("object-src 'none'");
      expect(NONCE.exec(policy)?.[1]).toBeTruthy();
      expect(await response.text()).toBe(body);
    }
  );

  it("uses a fresh nonce for each answer", async () => {
    const a = NONCE.exec(
      (await answer("<p/>", "text/html")).headers.get(POLICY) ?? ""
    );
    const b = NONCE.exec(
      (await answer("<p/>", "text/html")).headers.get(POLICY) ?? ""
    );
    expect(a?.[1]).not.toBe(b?.[1]);
  });

  it("keeps a policy the API sent, next to the app's", async () => {
    const response = await answer("<p/>", "text/html", {
      "content-security-policy-report-only": "default-src 'none'",
    });
    const policy = response.headers.get(POLICY) ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'self'");
  });
});

describe("API proxy route: the account a page was opened for", () => {
  const ANN = "11111111-1111-4111-8111-111111111111";
  const BEN = "22222222-2222-4222-8222-222222222222";

  function benSignedIn() {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    signedIn(fetcher);
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "access-ben",
      user: { email: "ben@example.com", full_name: "Ben Baptiste", id: BEN },
    });
    return fetcher;
  }

  const write = (path: string, account?: string, method = "POST") =>
    request(path, {
      body: method === "DELETE" ? undefined : "{}",
      headers: account ? { "x-page-account": account } : {},
      method,
    });

  it.each([
    ["POST", "/api/v1/eregister/observations"],
    ["POST", "/api/v1/eregister/observations/o1/accept"],
    ["POST", "/api/v1/eregister/observations/o1/correct"],
    ["POST", "/api/v1/eregister/org/missing-hours/recover"],
    ["POST", "/api/v1/aviationmet/org/tafs/t1/issue"],
    ["POST", "/api/v1/aviationmet/org/warnings/w1/check"],
    // The spelling of the browser does not matter: the validated path is compared.
    ["POST", "/api/v1/%65register/observations"],
    ["PATCH", "/api/v1/eregister/stations/78958"],
    ["DELETE", "/api/v1/eregister/observations/o1"],
    ["POST", "/api/v1/hr/leave-requests"],
    ["PATCH", "/api/v1/hr/leave-requests/l1"],
  ])(
    "refuses %s %s from a page of another account and says who is signed in",
    async (method, path) => {
      const fetcher = benSignedIn();
      const handler = { DELETE, PATCH, POST }[method] ?? POST;

      const response = await handler(write(path, ANN, method));

      expect(response.status).toBe(412);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({
        code: "account_changed",
        signed_in: { email: "ben@example.com", name: "Ben Baptiste" },
      });
      expect(fetcher).not.toHaveBeenCalled();
    }
  );

  it.each(["/api/v1/eregister/observations", "/api/v1/hr/leave-requests"])(
    "asks for a reload when a write to %s names no account",
    async (path) => {
      const fetcher = benSignedIn();

      const response = await POST(write(path));

      expect(response.status).toBe(412);
      expect(await response.json()).toEqual({
        detail: expect.stringContaining("out of date"),
      });
      expect(fetcher).not.toHaveBeenCalled();
    }
  );

  it("answers 409 to a TAF or warning page that names no account: it shows that reason", async () => {
    const fetcher = benSignedIn();

    const response = await POST(write("/api/v1/aviationmet/org/tafs/t1/issue"));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      detail: expect.stringContaining("reload the page"),
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("tells a page older than the check to reload, in the answer that it lists", async () => {
    const fetcher = benSignedIn();
    const path = "/api/v1/eregister/observations/validate-synop";

    const old = await POST(write(path));
    expect(old.status).toBe(200);
    expect(await old.json()).toMatchObject({
      issues: [
        {
          field: "This page",
          message: expect.stringContaining(
            "reload the page, and check whose name"
          ),
          severity: "error",
        },
      ],
      valid: false,
    });
    expect((await POST(write(path, ANN))).status).toBe(412);
    expect(fetcher).not.toHaveBeenCalled();
    await POST(write(path, BEN));
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("passes a write from a page of the account that is signed in, without the header", async () => {
    const fetcher = benSignedIn();

    const response = await POST(write("/api/v1/eregister/observations", BEN));

    expect(response.status).toBe(200);
    const [, init] = fetcher.mock.calls[0] ?? [];
    const sent = new Headers(init.headers);
    expect(sent.get("authorization")).toBe("Bearer access-ben");
    expect(sent.get("x-page-account")).toBeNull();
  });

  const read = (path: string, account?: string) =>
    GET(
      request(path, { headers: account ? { "x-page-account": account } : {} })
    );

  it.each([
    "/api/v1/hr/profile/me",
    "/api/v1/hr/signature/me",
    "/api/v1/hr/timesheets/prefill?period=2026-07",
    "/api/v1/hr/timesheets",
    "/api/v1/hr/leave-requests",
    "/api/v1/hr/employment/u1",
    "/api/v1/audit/employee/u1",
    "/api/v1/%68r/profile/me",
    "/api/v1/notifications/preferences",
    "/api/v1/transport/admin/runs?day=2026-12-30",
  ])("compares the account of a page that reads %s", async (path) => {
    const fetcher = benSignedIn();

    const refused = await read(path, ANN);
    expect(refused.status).toBe(412);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.json()).toMatchObject({
      code: "account_changed",
      detail: expect.stringContaining("Not loaded: Ben Baptiste"),
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect((await read(path, BEN)).status).toBe(200);
    expect((await read(path)).status).toBe(200);
  });

  it.each([
    "/api/v1/auth/staff/me",
    "/api/v1/auth/users/me",
    "/api/v1/auth/access/me",
    "/api/v1/notifications",
    "/api/v1/notifications/unread-count",
    "/api/v1/cap/alerts",
    "/api/v1/eregister/observations",
  ])("lets a page of another account go on reading %s", async (path) => {
    const fetcher = benSignedIn();
    expect((await read(path, ANN)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("refuses a change of the own notifications that names no account", async () => {
    const fetcher = benSignedIn();
    const path = "/api/v1/notifications/preferences";
    expect((await POST(write(path))).status).toBe(412);
    expect((await POST(write(path, ANN))).status).toBe(412);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await POST(write(path, BEN))).status).toBe(200);
  });

  it("lets a write elsewhere go on that names no account", async () => {
    benSignedIn();
    expect((await POST(write("/api/v1/example/items"))).status).toBe(200);
  });

  it("compares the account on a warning raised from an alert", async () => {
    const fetcher = benSignedIn();
    const path = "/api/v1/cap/escalations";

    expect((await POST(write(path, ANN))).status).toBe(412);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await POST(write(path, BEN))).status).toBe(200);
    fetcher.mockClear();
    expect((await POST(write(path))).status).toBe(412);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
