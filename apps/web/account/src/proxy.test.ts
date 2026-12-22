import type { CspApp } from "@barrelsgd/ui/lib/content-security-policy";
import {
  ENFORCED_APPS,
  scriptNonceFromHeaders,
} from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { isPublicPath, proxy } from "@/proxy";

// The proxy reads production from the typed env module; switch it per call.
const mode = vi.hoisted(() => ({ nodeEnv: "test" }));
vi.mock("@/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/env")>();
  return {
    ...original,
    env: new Proxy(original.env, {
      get: (target, key, receiver) =>
        key === "NODE_ENV" ? mode.nodeEnv : Reflect.get(target, key, receiver),
    }),
  };
});

function request(
  path: string,
  cookie?: string,
  extra?: Record<string, string>
) {
  const headers = new Headers(extra);
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`http://localhost:3018${path}`, { headers });
}

describe("proxy", () => {
  it("lets visitors reach sign-in, the hand-off, health and the API proxy", () => {
    for (const path of [
      "/signin",
      "/auth/start",
      "/auth/callback",
      "/auth/logout",
      "/auth/reauth",
      "/account-deleted",
      "/api/health",
      "/api/v1/profile-images/me",
    ]) {
      expect(proxy(request(path)).status, path).toBe(200);
    }
  });

  it("sends a signed-out visitor from the profile page to sign-in with the path kept", () => {
    const response = proxy(request("/?tab=photo"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/?tab=photo");
  });

  it("still redirects a document load of sign-in (#2348)", () => {
    const response = proxy(
      request("/auth/start", undefined, { "sec-fetch-dest": "document" })
    );
    expect(response.status).not.toBe(204);
  });

  it("still sends a signed-out router fetch of a protected page to sign-in (#2348)", () => {
    const response = proxy(
      request("/", undefined, { "sec-fetch-dest": "empty" })
    );
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/signin");
  });

  it("answers a client fetch of sign-in with a plain page, never a cross-origin redirect (#2348)", () => {
    for (const path of ["/signin", "/auth/start?returnTo=%2F"]) {
      const response = proxy(request(path, undefined, { rsc: "1" }));
      expect(response.status, path).toBe(204);
      expect(response.headers.get("location"), path).toBeNull();
      expect(response.body, path).toBeNull();
    }
  });

  it("knows a router fetch from Sec-Fetch-Dest, all that Next leaves a proxy (#2348)", () => {
    const response = proxy(
      request("/signin", undefined, { "sec-fetch-dest": "empty" })
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("location")).toBeNull();
  });

  it("lets a request with the account session cookie through", () => {
    expect(proxy(request("/", "account_session=abc")).status).toBe(200);
  });

  it("marks the onboarding flow as seen on its first visit (#3427)", () => {
    mode.nodeEnv = "production";
    try {
      const response = proxy(
        request("/welcome?step=name", "account_session=abc")
      );
      const cookie = response.cookies.get("account_onboarding_done");
      expect(cookie?.value).toBe("1");
      expect(cookie?.secure).toBe(true);
      expect(cookie?.httpOnly).toBe(true);
      expect(cookie?.maxAge).toBe(60 * 60 * 24 * 365);
      expect(cookie?.path).toBe("/");
    } finally {
      mode.nodeEnv = "test";
    }
  });

  it("leaves the cookie alone elsewhere, when already set, and over http in dev", () => {
    expect(
      proxy(request("/", "account_session=abc")).cookies.get(
        "account_onboarding_done"
      )
    ).toBeUndefined();
    expect(
      proxy(
        request("/welcome", "account_session=abc; account_onboarding_done=1")
      ).cookies.get("account_onboarding_done")
    ).toBeUndefined();
    expect(
      proxy(request("/welcome", "account_session=abc")).cookies.get(
        "account_onboarding_done"
      )?.secure
    ).toBeFalsy();
  });

  it("treats a path that only starts with a public word as private", () => {
    expect(isPublicPath("/signinx")).toBe(false);
    expect(isPublicPath("/authority")).toBe(false);
    expect(isPublicPath("/apiary")).toBe(false);
    expect(isPublicPath("/account-deletedx")).toBe(false);
    expect(isPublicPath("/delete-account")).toBe(false);
    expect(isPublicPath("/")).toBe(false);
  });
});

const SCRIPT_NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;

describe("proxy content security policy (nonce, #2348)", () => {
  function production(path: string, cookie?: string) {
    mode.nodeEnv = "production";
    try {
      return proxy(request(path, cookie));
    } finally {
      mode.nodeEnv = "test";
    }
  }

  function scriptSrc(value: string | null): string {
    return (
      (value ?? "")
        .split("; ")
        .find((part) => part.startsWith("script-src ")) ?? ""
    );
  }

  it("sets a fresh nonce per request and no unsafe-inline in script-src", () => {
    const policyA = production("/", "account_session=abc").headers.get(
      "content-security-policy"
    );
    const policyB = production("/", "account_session=abc").headers.get(
      "content-security-policy"
    );
    const nonceA = SCRIPT_NONCE.exec(scriptSrc(policyA))?.[1];
    const nonceB = SCRIPT_NONCE.exec(scriptSrc(policyB))?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceB).toBeTruthy();
    expect(nonceA).not.toBe(nonceB);
    expect(scriptSrc(policyA)).toContain("'strict-dynamic'");
    expect(scriptSrc(policyA)).not.toContain("unsafe-inline");
    expect(scriptSrc(policyA)).not.toContain("unsafe-eval");
  });

  it("forwards the same policy to Next on the request", () => {
    for (const path of ["/signin", "/account-deleted"]) {
      const response = production(path);
      expect(response.status, path).toBe(200);
      expect(
        response.headers.get("x-middleware-request-content-security-policy"),
        path
      ).toBe(response.headers.get("content-security-policy"));
    }
  });

  it("sends the policy on the signed-out redirect to sign-in", () => {
    const response = production("/security");
    expect(response.status).toBe(307);
    expect(response.headers.get("content-security-policy")).toContain(
      "'nonce-"
    );
  });

  it("marks pages and the sign-in redirect no-transform (Cloudflare rewrites)", () => {
    for (const response of [
      production("/", "account_session=abc"),
      production("/account-deleted"),
      production("/security"),
    ]) {
      expect(response.headers.get("cache-control")).toContain("no-transform");
    }
  });

  it("keeps the profile photo hosts allowed when enforcing", () => {
    const policy =
      production("/", "account_session=abc").headers.get(
        "content-security-policy"
      ) ?? "";
    expect(policy).toContain("https://nyc3.digitaloceanspaces.com");
  });

  it("sends no policy outside production (Next dev needs eval)", () => {
    const response = proxy(request("/", "account_session=abc"));
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(
      response.headers.get("x-middleware-request-content-security-policy")
    ).toBeNull();
  });
});

// A client may send its own CSP request header. It must never reach Next or
// decide the theme-script nonce, enforced or on the Report-Only rollback path.
const SPOOFED_POLICY = "script-src 'nonce-c3Bvb2ZlZA==' 'unsafe-inline'";

describe("proxy drops a client-sent CSP request header (#2348)", () => {
  function spoofed() {
    mode.nodeEnv = "production";
    try {
      return proxy(
        new NextRequest("http://localhost:3018/", {
          headers: {
            cookie: "account_session=abc",
            "content-security-policy": SPOOFED_POLICY,
            "content-security-policy-report-only": SPOOFED_POLICY,
          },
        })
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
    expect(ENFORCED_APPS.has("account")).toBe(true);
    const response = spoofed();
    expectOwnNonceOnly(response);
    expect(
      forwardedTo(response).get("content-security-policy-report-only")
    ).toBeNull();
  });

  it("forwards only its own Report-Only policy on the rollback path", () => {
    const enforced = ENFORCED_APPS as Set<CspApp>;
    enforced.delete("account");
    try {
      const response = spoofed();
      expect(response.headers.get("content-security-policy")).toBeNull();
      expect(forwardedTo(response).get("content-security-policy")).toBeNull();
      expectOwnNonceOnly(response);
    } finally {
      enforced.add("account");
    }
  });
});
