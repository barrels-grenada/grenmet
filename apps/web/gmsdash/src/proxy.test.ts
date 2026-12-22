import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";

// The proxy reads production from the typed env module; switch it per call.
const mode = vi.hoisted(() => ({ nodeEnv: "test" }));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: new Proxy(original.env, {
      get: (target, key, receiver) =>
        key === "NODE_ENV" ? mode.nodeEnv : Reflect.get(target, key, receiver),
    }),
  };
});

// startAppSignIn is server-only; the proxy test runs in node, not the RSC layer.
vi.mock("server-only", () => ({}));

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3013${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

/** Calls the proxy as production (nonce policy) or as a test run (no header). */
function call(
  path: string,
  cookie?: string,
  isProduction = false,
  extra?: HeadersInit
) {
  mode.nodeEnv = isProduction ? "production" : "test";
  try {
    return (proxy as (r: NextRequest, event: unknown) => Response)(
      new NextRequest(`http://localhost:3013${path}`, {
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(extra as Record<string, string>),
        },
      }),
      {}
    );
  } finally {
    mode.nodeEnv = "test";
  }
}

const STATE_SHAPE = /^[A-Za-z0-9_-]+$/u;

describe("proxy", () => {
  it("lets visitors read the home page and start sign-in", () => {
    for (const path of ["/", "/auth/start", "/api/health"]) {
      expect(proxy(request(path)).status).toBe(200);
    }
  });

  it("sends signed-out visitors from private pages to sign-in", () => {
    const response = proxy(request("/meteogram?point=mbia"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/meteogram?point=mbia");
  });

  it("lets a request with a session cookie through", () => {
    const response = proxy(request("/access", "gmsdash_session=abc"));
    expect(response.status).toBe(200);
  });

  it("still redirects a document load of sign-in (#2348)", () => {
    const response = call("/auth/start", undefined, false, {
      "sec-fetch-dest": "document",
    });
    expect(response.status).not.toBe(204);
  });

  it("still sends a signed-out router fetch of a private page to sign-in (#2348)", () => {
    const response = call("/meteogram", undefined, false, {
      "sec-fetch-dest": "empty",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/signin");
  });

  it("answers a client fetch of /signin or /auth/start with a bare 204, not the auth redirect", () => {
    for (const path of ["/signin?returnTo=%2Fx", "/auth/start"]) {
      const response = call(path, undefined, false, { rsc: "1" });
      expect(response.status, path).toBe(204);
      expect(response.headers.get("location"), path).toBeNull();
      expect(response.body, path).toBeNull();
    }
    // All that Next leaves a proxy of a router fetch.
    const stripped = call("/signin", undefined, false, {
      "sec-fetch-dest": "empty",
    });
    expect(stripped.status).toBe(204);
    expect(stripped.headers.get("location")).toBeNull();
    const prefetch = call("/signin?_rsc=abc");
    expect(prefetch.status).toBe(204);
    expect(prefetch.headers.get("location")).toBeNull();
  });

  it("keeps a failed sign-in on the page instead of looping back to auth", () => {
    const response = proxy(request("/signin?sign_in=expired"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("sends signed-out /signin visitors to auth in one hop, with state and return path", () => {
    const response = proxy(
      request("/signin?returnTo=%2Fmeteogram%3Fpoint%3Dmbia")
    );
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/continue");
    expect(location.searchParams.get("app")).toBe("gmsdash");
    expect(location.searchParams.get("state")).toMatch(STATE_SHAPE);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("_sso=");
    expect(cookie).toContain(
      encodeURIComponent(encodeURIComponent("/meteogram?point=mbia"))
    );
    expect(cookie).toContain("Path=/auth");
  });
});

// The per-request nonce policy (#2348 slice 5). gmsdash is Report-Only until
// its clean report window, so the policy comes in the Report-Only header.
const SCRIPT_NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;
const POLICY_HEADER = "content-security-policy-report-only";
const SESSION = "gmsdash_session=abc";

function scriptSrc(value: string | null): string {
  return (
    (value ?? "").split("; ").find((part) => part.startsWith("script-src ")) ??
    ""
  );
}

describe("proxy content security policy (nonce, Report-Only)", () => {
  it("sends a fresh nonce per request, with strict-dynamic and no unsafe-inline", () => {
    const a = call("/", undefined, true).headers.get(POLICY_HEADER);
    const b = call("/", undefined, true).headers.get(POLICY_HEADER);
    const nonceA = SCRIPT_NONCE.exec(scriptSrc(a))?.[1];
    const nonceB = SCRIPT_NONCE.exec(scriptSrc(b))?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceB).toBeTruthy();
    expect(nonceA).not.toBe(nonceB);
    expect(scriptSrc(a)).toContain("'strict-dynamic'");
    expect(scriptSrc(a)).not.toContain("unsafe-inline");
    expect(scriptSrc(a)).not.toContain("unsafe-eval");
  });

  it("never sends an enforcing Content-Security-Policy (not in ENFORCED_APPS yet)", () => {
    const response = call("/", SESSION, true);
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(response.headers.get(POLICY_HEADER)).toContain("'nonce-");
  });

  it("puts the policy on the sign-in redirect and on the sign-in hand-off", () => {
    const redirect = call("/meteogram?point=mbia", undefined, true);
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get(POLICY_HEADER)).toContain("'nonce-");
    const handOff = call("/signin?returnTo=%2Faccess", undefined, true);
    expect(handOff.status).toBe(307);
    expect(handOff.headers.get(POLICY_HEADER)).toContain("'nonce-");
  });

  it("marks every response no-transform, so Cloudflare does not rewrite the HTML", () => {
    expect(call("/", SESSION, true).headers.get("cache-control")).toContain(
      "no-transform"
    );
    expect(
      call("/meteogram", undefined, true).headers.get("cache-control")
    ).toContain("no-transform");
  });

  it("forwards the same policy to Next on the request, so Next nonces its own scripts", () => {
    const response = call("/", SESSION, true);
    expect(response.headers.get(`x-middleware-request-${POLICY_HEADER}`)).toBe(
      response.headers.get(POLICY_HEADER)
    );
  });

  it("drops a client-sent CSP request header, so it never picks the nonce", () => {
    const spoofed = "script-src 'nonce-c3Bvb2ZlZA==' 'unsafe-inline'";
    const response = call("/", SESSION, true, {
      "content-security-policy": spoofed,
      [POLICY_HEADER]: spoofed,
    });
    const forwarded =
      response.headers.get(`x-middleware-request-${POLICY_HEADER}`) ?? "";
    expect(forwarded).not.toContain("c3Bvb2ZlZA==");
    expect(
      response.headers.get("x-middleware-request-content-security-policy")
    ).toBeNull();
    const nonce = SCRIPT_NONCE.exec(forwarded)?.[1];
    expect(nonce).toBeTruthy();
    expect(nonce).not.toBe("c3Bvb2ZlZA==");
    const scripts = new Headers({ [POLICY_HEADER]: forwarded });
    expect(scriptNonceFromHeaders(scripts)).toBe(nonce);
  });

  it("lets browsers post reports to /csp-report without a session, not redirected", () => {
    const response = call("/csp-report", undefined, true);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("keeps the Cache-Control that route handlers set", () => {
    for (const path of ["/csp-report", "/api/health", "/auth/start"]) {
      const response = call(path, undefined, true);
      expect(response.headers.get("cache-control"), path).toBeNull();
      expect(response.headers.get(POLICY_HEADER), path).toContain("'nonce-");
    }
  });

  it("sends no policy outside production", () => {
    expect(call("/", SESSION).headers.get(POLICY_HEADER)).toBeNull();
  });
});
