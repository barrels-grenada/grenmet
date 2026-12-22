import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";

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

const nonce = /'nonce-([A-Za-z0-9+/=]+)'/u;

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3044${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

describe("proxy", () => {
  it("sends a signed-out visitor to sign-in with the page to return to", () => {
    const response = proxy(request("/gaa"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/gaa");
  });

  it("answers 401 to a signed-out poll instead of redirecting it", () => {
    expect(proxy(request("/api/picture/gaa")).status).toBe(401);
  });

  it("lets the health check and a signed-in visitor through", () => {
    expect(proxy(request("/api/health")).headers.get("location")).toBeNull();
    const signedIn = proxy(request("/gaa", "ops_session=abc"));
    expect(signedIn.headers.get("location")).toBeNull();
  });
});

describe("proxy content security policy", () => {
  it("sends no policy outside production", () => {
    const response = proxy(request("/", "ops_session=abc"));
    expect(
      response.headers.get("content-security-policy-report-only")
    ).toBeNull();
    expect(response.headers.get("content-security-policy")).toBeNull();
  });

  it("sends a fresh nonce per request, with strict-dynamic and no unsafe-inline", () => {
    mode.nodeEnv = "production";
    try {
      const policy = () =>
        proxy(request("/", "ops_session=abc")).headers.get(
          "content-security-policy"
        ) ?? "";
      const a = policy();
      const b = policy();
      expect(nonce.exec(a)?.[1]).toBeTruthy();
      expect(nonce.exec(a)?.[1]).not.toBe(nonce.exec(b)?.[1]);
      const scriptSrc =
        a.split("; ").find((part) => part.startsWith("script-src ")) ?? "";
      expect(scriptSrc).toContain("'strict-dynamic'");
      expect(scriptSrc).not.toContain("unsafe-inline");
    } finally {
      mode.nodeEnv = "test";
    }
  });

  it.each(["/signin?returnTo=%2Fgaa&_rsc=abc12", "/auth/start?_rsc=abc12"])(
    "answers a client fetch of %s without a cross-origin redirect",
    (path) => {
      const response = proxy(request(path));
      expect(response.status).toBe(204);
      expect(response.headers.get("location")).toBeNull();
    }
  );
});

describe("log notices", () => {
  const cookies = "ops_session=abc; ops_flash=conflict.entry";

  it("is spent as the handover list is served, so a reload has none", () => {
    const response = proxy(request("/gaa/log/handovers", cookies));
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=; Path=/gaa/log/handovers; Max-Age=0"
    );
  });

  it("spends a follow notice on the page for the chosen log", () => {
    const response = proxy(
      request(
        "/gaa/log/following?log=olg_2",
        "ops_session=abc; ops_flash=ok.follow"
      )
    );
    expect(response.headers.get("set-cookie")).toContain(
      "ops_flash=; Path=/gaa/log/following; Max-Age=0"
    );
  });

  it("is left alone on other pages", () => {
    for (const path of ["/gaa/log", "/a;Domain=x/log/handovers"]) {
      const response = proxy(request(path, cookies));
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});
