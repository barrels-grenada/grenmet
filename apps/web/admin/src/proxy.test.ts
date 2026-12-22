import type { CspApp } from "@barrelsgd/ui/lib/content-security-policy";
import {
  ENFORCED_APPS,
  scriptNonceFromHeaders,
} from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET as startRoute } from "@/app/auth/start/route";
import { env } from "@/lib/env";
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

function call(path: string, cookie?: string, isProduction = false) {
  mode.nodeEnv = isProduction ? "production" : "test";
  // Next calls proxy(request, event); the event is not a flag.
  return (proxy as (request: NextRequest, event: unknown) => Response)(
    new NextRequest(`http://localhost:3012${path}`, {
      headers: cookie ? { cookie } : {},
    }),
    {}
  ) as ReturnType<typeof proxy>;
}

const STATE_PARAM = /state=[^&]+/u;
const COOKIE_STATE = /[=][A-Za-z0-9_-]+\./u;
// The two cookies are minted at slightly different instants, so the expiry
// second can differ; compare everything except that timestamp.
const COOKIE_EXPIRES = /Expires=[^;]+/iu;

describe("proxy", () => {
  it("sends visitors without a session to sign-in with a return path", () => {
    const response = call("/organisations?page=2");
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/organisations?page=2");
  });

  it("lets the sign-in, callback and health routes through", () => {
    for (const path of ["/auth/start", "/auth/callback", "/api/health"]) {
      expect(call(path).headers.get("location")).toBeNull();
    }
  });

  it("lets a request with a session cookie reach the server-side check", () => {
    expect(
      call("/", "barrels_admin_session=abc").headers.get("location")
    ).toBeNull();
  });

  it("sends signed-out /signin visitors to auth in one hop, the same hand-off /auth/start makes", () => {
    const path = "/signin?returnTo=%2Forganisations%3Fpage%3D2";
    const response = call(path);
    expect(response.status).toBe(307);
    const viaStart = startRoute(
      new NextRequest(
        "http://localhost:3012/auth/start?returnTo=%2Forganisations%3Fpage%3D2"
      )
    );
    // The state is random per request; everything else must match.
    const normalise = (value: string | null) =>
      (value ?? "").replace(STATE_PARAM, "state=STATE");
    const normaliseCookie = (value: string | null) =>
      (value ?? "")
        .replace(COOKIE_STATE, "=STATE.")
        .replace(COOKIE_EXPIRES, "Expires=EXPIRES");
    expect(normalise(response.headers.get("location"))).toBe(
      normalise(viaStart.headers.get("location"))
    );
    expect(normaliseCookie(response.headers.get("set-cookie"))).toBe(
      normaliseCookie(viaStart.headers.get("set-cookie"))
    );
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin).toBe(new URL(env.AUTH_APP_URL).origin);
    expect(location.pathname).toBe("/continue");
    expect(location.searchParams.get("app")).toBe("barrels-admin");
    expect(response.headers.get("set-cookie")).toContain(
      `${env.BARRELS_ADMIN_SESSION_COOKIE_NAME}_sso=`
    );
    expect(response.headers.get("set-cookie")?.split("; ")).toContain("Path=/");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps the expired sign-in message on the sign-in page", () => {
    expect(
      call("/signin?sign_in=expired", undefined, true).headers.get("location")
    ).toBeNull();
  });
});

const SCRIPT_NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;

describe("proxy content security policy (nonce)", () => {
  function scriptSrc(value: string | null): string {
    const directive = (value ?? "")
      .split("; ")
      .find((part) => part.startsWith("script-src "));
    return directive ?? "";
  }

  it("sets a fresh nonce per request and no unsafe-inline in script-src", () => {
    {
      const a = call("/signin?sign_in=expired", undefined, true);
      const b = call("/signin?sign_in=expired", undefined, true);
      const policyA = a.headers.get("content-security-policy");
      const policyB = b.headers.get("content-security-policy");
      const nonceA = SCRIPT_NONCE.exec(scriptSrc(policyA))?.[1];
      const nonceB = SCRIPT_NONCE.exec(scriptSrc(policyB))?.[1];
      expect(nonceA).toBeTruthy();
      expect(nonceB).toBeTruthy();
      expect(nonceA).not.toBe(nonceB);
      expect(scriptSrc(policyA)).toContain("'strict-dynamic'");
      expect(scriptSrc(policyA)).not.toContain("unsafe-inline");
      expect(scriptSrc(policyA)).not.toContain("unsafe-eval");
    }
  });

  it("sends the policy on the signed-out redirect to sign-in", () => {
    const response = call("/signin", undefined, true);
    expect(response.headers.get("location")).not.toBeNull();
    expect(response.headers.get("content-security-policy")).toContain(
      "'nonce-"
    );
  });

  it("marks every response no-transform, keeping the sign-in hand-off no-store", () => {
    // Cloudflare Email Obfuscation injects a script without the nonce; the
    // address would show as "[email protected]" (#2348).
    expect(
      call("/", "barrels_admin_session=abc", true).headers.get("cache-control")
    ).toContain("no-transform");
    expect(call("/signin", undefined, true).headers.get("cache-control")).toBe(
      "no-store, no-transform"
    );
    expect(call("/organisations").headers.get("cache-control")).toBeNull();
  });

  it("forwards the same policy to Next on the request, and on redirects", () => {
    {
      const pass = call("/signin?sign_in=expired", undefined, true);
      expect(
        pass.headers.get("x-middleware-request-content-security-policy")
      ).toBe(pass.headers.get("content-security-policy"));
      const redirect = call("/organisations", undefined, true);
      expect(redirect.status).toBe(307);
      expect(redirect.headers.get("content-security-policy")).toContain(
        "'nonce-"
      );
    }
  });
});

// A client may send its own CSP request header. It must never reach Next or
// decide the theme-script nonce, enforced or on the Report-Only rollback path.
const SPOOFED_POLICY = "script-src 'nonce-c3Bvb2ZlZA==' 'unsafe-inline'";

describe("proxy drops a client-sent CSP request header (#2348)", () => {
  function spoofed() {
    mode.nodeEnv = "production";
    try {
      return (proxy as (request: NextRequest, event: unknown) => Response)(
        new NextRequest("http://localhost:3012/", {
          headers: {
            cookie: "barrels_admin_session=abc",
            "content-security-policy": SPOOFED_POLICY,
            "content-security-policy-report-only": SPOOFED_POLICY,
          },
        }),
        {}
      );
    } finally {
      mode.nodeEnv = "test";
    }
  }

  /** The request headers Next will see, rebuilt from the proxy's response. */
  function forwardedTo(response: Response): Headers {
    const names = (
      response.headers.get("x-middleware-override-headers") ?? ""
    ).split(",");
    const headers = new Headers();
    for (const name of names.filter(Boolean)) {
      const value = response.headers.get(`x-middleware-request-${name}`);
      if (value !== null) {
        headers.set(name, value);
      }
    }
    return headers;
  }

  function expectOwnNonceOnly(response: Response) {
    const forwarded = forwardedTo(response);
    const sent =
      response.headers.get("content-security-policy") ??
      response.headers.get("content-security-policy-report-only") ??
      "";
    expect(JSON.stringify([...forwarded.entries()])).not.toContain(
      "c3Bvb2ZlZA=="
    );
    const nonce = scriptNonceFromHeaders(forwarded);
    expect(nonce).toBeTruthy();
    expect(nonce).not.toBe("c3Bvb2ZlZA==");
    expect(sent).toContain(`'nonce-${nonce}'`);
  }

  it("forwards only its own policy when enforced", () => {
    expect(ENFORCED_APPS.has("admin")).toBe(true);
    const response = spoofed();
    expectOwnNonceOnly(response);
    expect(
      forwardedTo(response).get("content-security-policy-report-only")
    ).toBeNull();
  });

  it("forwards only its own Report-Only policy on the rollback path", () => {
    const enforced = ENFORCED_APPS as Set<CspApp>;
    enforced.delete("admin");
    try {
      const response = spoofed();
      expect(response.headers.get("content-security-policy")).toBeNull();
      expect(forwardedTo(response).get("content-security-policy")).toBeNull();
      expectOwnNonceOnly(response);
    } finally {
      enforced.add("admin");
    }
  });
});

describe("a deployed app's session cookie", () => {
  it("is read under its __Host- name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const response = await call("/", "__Host-barrels_admin_session=abc", true);
    expect(response.headers.get("location")).toBeNull();
    vi.unstubAllEnvs();
  });
});
