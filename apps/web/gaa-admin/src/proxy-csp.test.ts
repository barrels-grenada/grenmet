import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

// The proxy reads production from the typed env module; switch it per call.
const mode = vi.hoisted(() => ({ nodeEnv: "test" }));
vi.mock("@/lib/env", () => ({
  getCapDeskUrl: () => "https://cap.test/desk",
  env: {
    get NODE_ENV() {
      return mode.nodeEnv;
    },
    NEXT_PUBLIC_SENTRY_DSN: undefined,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: undefined,
  },
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://trusted-api:8000",
  getAuthApiPrefix: () => "/api/v1",
  getSessionCookieName: () => "test-session",
  getAuthConfig: () => ({
    appName: "gaa-admin",
    authApiBaseUrl: "http://trusted-api:8000",
    authApiPrefix: "/api/v1",
    authAppUrl: "https://auth.test",
    sessionCookieName: "test-session",
  }),
}));
vi.mock("server-only", () => ({}));

import { proxy } from "./proxy";

const POLICY_HEADER = "content-security-policy-report-only";
const SCRIPT_NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;

function call(
  path: string,
  {
    production = true,
    cookie,
    extra,
  }: {
    production?: boolean;
    cookie?: string;
    extra?: Record<string, string>;
  } = {}
): Response {
  mode.nodeEnv = production ? "production" : "test";
  try {
    return proxy(
      new NextRequest(`https://admin.test${path}`, {
        headers: { ...(cookie ? { cookie } : {}), ...extra },
      })
    );
  } finally {
    mode.nodeEnv = "test";
  }
}

function scriptSrc(value: string | null): string {
  return (
    (value ?? "").split("; ").find((part) => part.startsWith("script-src ")) ??
    ""
  );
}

describe("gaa-admin proxy content security policy (nonce, Report-Only, #2348)", () => {
  it("sends a fresh nonce per request, strict-dynamic, no unsafe-inline", () => {
    const a = scriptSrc(
      call("/", { cookie: "test-session=abc" }).headers.get(POLICY_HEADER)
    );
    const b = scriptSrc(
      call("/", { cookie: "test-session=abc" }).headers.get(POLICY_HEADER)
    );
    const nonceA = SCRIPT_NONCE.exec(a)?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceA).not.toBe(SCRIPT_NONCE.exec(b)?.[1]);
    expect(a).toContain("'strict-dynamic'");
    expect(a).not.toContain("unsafe-inline");
    expect(a).not.toContain("unsafe-eval");
  });

  it("never sends an enforcing Content-Security-Policy", () => {
    const response = call("/", { cookie: "test-session=abc" });
    expect(response.headers.get("content-security-policy")).toBeNull();
  });

  it("puts the policy on the sign-in redirect and on the sign-in hand-off", () => {
    const redirect = call("/organisations");
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get(POLICY_HEADER)).toContain("'nonce-");
    const handOff = call("/signin?returnTo=%2Fhr");
    expect(handOff.status).toBe(307);
    expect(handOff.headers.get(POLICY_HEADER)).toContain("'nonce-");
  });

  it("marks page responses no-transform", () => {
    expect(
      call("/", { cookie: "test-session=abc" }).headers.get("cache-control")
    ).toContain("no-transform");
  });

  it("forwards the same policy to Next on the request", () => {
    const response = call("/", { cookie: "test-session=abc" });
    expect(response.headers.get(`x-middleware-request-${POLICY_HEADER}`)).toBe(
      response.headers.get(POLICY_HEADER)
    );
  });

  it("drops a client-sent CSP request header, so it never picks the nonce", () => {
    const spoofed = "script-src 'nonce-c3Bvb2ZlZA==' 'unsafe-inline'";
    const response = call("/", {
      cookie: "test-session=abc",
      extra: { "content-security-policy": spoofed, [POLICY_HEADER]: spoofed },
    });
    const forwarded =
      response.headers.get(`x-middleware-request-${POLICY_HEADER}`) ?? "";
    expect(forwarded).not.toContain("c3Bvb2ZlZA==");
    expect(
      response.headers.get("x-middleware-request-content-security-policy")
    ).toBeNull();
    const nonce = SCRIPT_NONCE.exec(forwarded)?.[1];
    expect(nonce).toBeTruthy();
    expect(
      scriptNonceFromHeaders(new Headers({ [POLICY_HEADER]: forwarded }))
    ).toBe(nonce);
  });

  it("leaves API rewrites without a policy", () => {
    const response = call("/_backend/browser-session");
    expect(response.headers.get("x-middleware-rewrite")).toBeTruthy();
    expect(response.headers.get(POLICY_HEADER)).toBeNull();
  });

  it("lets browsers post reports to /csp-report without a session, and keeps handler caching", () => {
    const report = call("/csp-report");
    expect(report.status).toBe(200);
    expect(report.headers.get("location")).toBeNull();
    expect(report.headers.get("cache-control")).toBeNull();
    expect(call("/api/health").headers.get("cache-control")).toBeNull();
  });

  it("sends no policy outside production", () => {
    expect(
      call("/", { production: false, cookie: "test-session=abc" }).headers.get(
        POLICY_HEADER
      )
    ).toBeNull();
  });
});
