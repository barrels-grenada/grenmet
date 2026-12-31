import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

// The proxy reads production from the typed env module; switch it per call.
const mode = vi.hoisted(() => ({ nodeEnv: "test" }));
vi.mock("@/env", () => ({
  env: {
    get NODE_ENV() {
      return mode.nodeEnv;
    },
    HR_SESSION_COOKIE_NAME: "hr_session",
    NEXT_PUBLIC_SENTRY_DSN: undefined,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: undefined,
  },
}));

import { proxy } from "./proxy";

const POLICY_HEADER = "content-security-policy";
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
      new NextRequest(`http://localhost:3016${path}`, {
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

describe("hr proxy content security policy (nonce, enforced, #2348)", () => {
  it("sends a fresh nonce per request, strict-dynamic, no unsafe-inline", () => {
    const a = scriptSrc(
      call("/acme", { cookie: "hr_session=abc" }).headers.get(POLICY_HEADER)
    );
    const b = scriptSrc(
      call("/acme", { cookie: "hr_session=abc" }).headers.get(POLICY_HEADER)
    );
    const nonceA = SCRIPT_NONCE.exec(a)?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceA).not.toBe(SCRIPT_NONCE.exec(b)?.[1]);
    expect(a).toContain("'strict-dynamic'");
    expect(a).not.toContain("unsafe-inline");
    expect(a).not.toContain("unsafe-eval");
  });

  it("puts the policy on the sign-in redirect for a signed-out visitor", () => {
    const redirect = call("/acme?tab=roster");
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get(POLICY_HEADER)).toContain("'nonce-");
    expect(redirect.headers.get("cache-control")).toContain("no-transform");
  });

  it("marks page responses no-transform and forwards the policy to Next", () => {
    const response = call("/acme", { cookie: "hr_session=abc" });
    expect(response.headers.get("cache-control")).toContain("no-transform");
    expect(
      call("/auth/not-done", { cookie: "hr_session=abc" }).headers.get(
        "cache-control"
      )
    ).toContain("no-transform");
    expect(response.headers.get(`x-middleware-request-${POLICY_HEADER}`)).toBe(
      response.headers.get(POLICY_HEADER)
    );
  });

  it("drops a client-sent CSP request header, so it never picks the nonce", () => {
    const spoofed = "script-src 'nonce-c3Bvb2ZlZA==' 'unsafe-inline'";
    const response = call("/acme", {
      cookie: "hr_session=abc",
      extra: {
        [POLICY_HEADER]: spoofed,
        "content-security-policy-report-only": spoofed,
      },
    });
    const forwarded =
      response.headers.get(`x-middleware-request-${POLICY_HEADER}`) ?? "";
    expect(forwarded).not.toContain("c3Bvb2ZlZA==");
    expect(
      response.headers.get(
        "x-middleware-request-content-security-policy-report-only"
      )
    ).toBeNull();
    const nonce = SCRIPT_NONCE.exec(forwarded)?.[1];
    expect(nonce).toBeTruthy();
    expect(
      scriptNonceFromHeaders(new Headers({ [POLICY_HEADER]: forwarded }))
    ).toBe(nonce);
  });

  it("lets browsers post reports to /csp-report without a session, and keeps handler caching", () => {
    const report = call("/csp-report");
    expect(report.status).toBe(200);
    expect(report.headers.get("location")).toBeNull();
    expect(report.headers.get("cache-control")).toBeNull();
    expect(call("/api/health").headers.get("cache-control")).toBeNull();
  });

  it.each([
    ["/signin?returnTo=%2Facme&_rsc=abc12", {}],
    ["/auth/start", { rsc: "1", "next-router-prefetch": "1" }],
  ])(
    "answers a client fetch of %s without a cross-origin redirect",
    (path, extra) => {
      const response = call(path, { extra });
      expect(response.status).toBe(204);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get(POLICY_HEADER)).toContain("'nonce-");
    }
  );

  it("sends no policy outside production", () => {
    expect(
      call("/acme", {
        production: false,
        cookie: "hr_session=abc",
      }).headers.get(POLICY_HEADER)
    ).toBeNull();
  });
});
