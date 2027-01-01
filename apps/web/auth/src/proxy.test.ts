import type { CspApp } from "@barrelsgd/ui/lib/content-security-policy";
import {
  ENFORCED_APPS,
  scriptNonceFromHeaders,
} from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { config, proxy } from "@/proxy";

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

function call(path: string, isProduction = true) {
  mode.nodeEnv = isProduction ? "production" : "test";
  return proxy(new NextRequest(`http://localhost:3000${path}`));
}

function scriptSrc(value: string | null): string {
  return (
    (value ?? "").split("; ").find((part) => part.startsWith("script-src ")) ??
    ""
  );
}

const SCRIPT_NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;

describe("auth proxy content security policy (nonce, #2348)", () => {
  it("sets a fresh nonce per request and no unsafe-inline in script-src", () => {
    const policyA = call("/").headers.get("content-security-policy");
    const policyB = call("/").headers.get("content-security-policy");
    const nonceA = SCRIPT_NONCE.exec(scriptSrc(policyA))?.[1];
    const nonceB = SCRIPT_NONCE.exec(scriptSrc(policyB))?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceB).toBeTruthy();
    expect(nonceA).not.toBe(nonceB);
    expect(scriptSrc(policyA)).toContain("'strict-dynamic'");
    expect(scriptSrc(policyA)).not.toContain("unsafe-inline");
    expect(scriptSrc(policyA)).not.toContain("unsafe-eval");
  });

  it("keeps Turnstile allowed in the enforced policy", () => {
    const policy = call("/code").headers.get("content-security-policy") ?? "";
    expect(policy).toContain("frame-src https://challenges.cloudflare.com");
    expect(scriptSrc(policy)).toContain("https://challenges.cloudflare.com");
  });

  it("forwards the same policy to Next on the request, so pages read the nonce", () => {
    const response = call("/signup");
    const policy = response.headers.get("content-security-policy");
    const forwarded = response.headers.get(
      "x-middleware-request-content-security-policy"
    );
    expect(forwarded).toBe(policy);
    expect(
      scriptNonceFromHeaders(
        new Headers({ "content-security-policy": forwarded ?? "" })
      )
    ).toBe(SCRIPT_NONCE.exec(scriptSrc(policy))?.[1]);
  });

  it("never redirects: it only adds headers", () => {
    for (const path of ["/", "/code", "/continue?app=x", "/signed-out"]) {
      const response = call(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("marks every response no-transform, so Cloudflare adds no un-nonced script", () => {
    for (const path of ["/", "/code", "/forgot-password"]) {
      const cacheControl = call(path).headers.get("cache-control") ?? "";
      expect(cacheControl, path).toContain("no-transform");
      expect(cacheControl, path).toContain("no-store");
    }
  });

  it("sends no policy outside production (Next dev needs eval)", () => {
    const response = call("/", false);
    expect(response.headers.get("cache-control")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(
      response.headers.get("content-security-policy-report-only")
    ).toBeNull();
    expect(
      response.headers.get("x-middleware-request-content-security-policy")
    ).toBeNull();
  });

  it.each([true, false])(
    "sends no-store for the Google callback (production: %s)",
    (isProduction) => {
      const response = call("/google/callback?code=example", isProduction);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  );

  it("skips static assets and the runtime settings script", () => {
    const pattern = new RegExp(`^${config.matcher[1]}$`, "u");
    expect(pattern.test("/_next/static/chunks/app.js")).toBe(false);
    expect(pattern.test("/runtime-env.js")).toBe(false);
    expect(pattern.test("/code")).toBe(true);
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
        new NextRequest("http://localhost:3000/code", {
          headers: {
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
    expect(ENFORCED_APPS.has("auth")).toBe(true);
    const response = spoofed();
    expectOwnNonceOnly(response);
    expect(
      forwardedTo(response).get("content-security-policy-report-only")
    ).toBeNull();
  });

  it("forwards only its own Report-Only policy on the rollback path", () => {
    const enforced = ENFORCED_APPS as Set<CspApp>;
    enforced.delete("auth");
    try {
      const response = spoofed();
      expect(response.headers.get("content-security-policy")).toBeNull();
      expect(forwardedTo(response).get("content-security-policy")).toBeNull();
      expectOwnNonceOnly(response);
    } finally {
      enforced.add("auth");
    }
  });
});
