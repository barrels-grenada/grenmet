import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

// Matcher tests do not need deployment credentials or the auth service.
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
// startAppSignIn is server-only; the proxy test runs in node, not the RSC layer.
vi.mock("server-only", () => ({}));

const desk = vi.hoisted(() => ({
  url: "https://cap.test/desk/" as string | undefined,
}));
vi.mock("@/lib/env", () => ({
  getCapDeskUrl: () => desk.url,
  env: {
    NODE_ENV: "test",
    NEXT_PUBLIC_SENTRY_DSN: undefined,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: undefined,
  },
}));

import { config, proxy } from "./proxy";

/**
 * Next compiles each matcher entry into an anchored path regex. Rebuilding it
 * here lets us assert which requests the proxy is asked to handle at all —
 * anything it never sees cannot be redirected to /signin.
 */
function runsProxyOn(pathname: string): boolean {
  return config.matcher.some((pattern) =>
    new RegExp(`^${pattern}$`, "u").test(pathname)
  );
}

const STATE_SHAPE = /^[A-Za-z0-9_-]+$/u;

describe("proxy matcher", () => {
  it("guards the wxwatch pages", () => {
    expect(runsProxyOn("/wxwatch")).toBe(true);
    expect(runsProxyOn("/wxwatch/2026/02/06")).toBe(true);
  });

  it("guards the other consolidated admin modules", () => {
    for (const path of ["/", "/cap", "/hr/forms", "/salesbus", "/wxproducts"]) {
      expect(runsProxyOn(path)).toBe(true);
    }
  });

  it("lets archive images through", () => {
    // next/image fetches these without the session cookie, so a redirect to
    // /signin renders as a broken image rather than a login prompt.
    expect(
      runsProxyOn("/wxwatch/2026/02/06/12/202602061239_atlsea_latestBW.gif")
    ).toBe(false);
    expect(
      runsProxyOn("/wxwatch/goes19/2026/09/04/14/202609041446_abc123_x.jpg")
    ).toBe(false);
    expect(runsProxyOn("/wxwatch/2026/02/06/12/wg8conv.GIF")).toBe(false);
  });

  it("keeps the API proxy route out of the proxy, so its body is not copied first (#2351)", () => {
    expect(runsProxyOn("/api/v1/x")).toBe(false);
    expect(runsProxyOn("/api/v1/hr/documents")).toBe(false);
    // The lookahead needs the slash: only the real prefix is exempt.
    expect(runsProxyOn("/api")).toBe(true);
    expect(runsProxyOn("/apiary")).toBe(true);
  });

  it("still lets the framework and app assets through", () => {
    expect(runsProxyOn("/_next/static/chunk.js")).toBe(false);
    expect(runsProxyOn("/favicon.ico")).toBe(false);
    // The map's web worker: sent to /signin, every map would stay blank.
    expect(runsProxyOn("/staff-alerts.js")).toBe(false);
    expect(runsProxyOn("/manifest.webmanifest")).toBe(false);
    expect(runsProxyOn("/staff-alerts.js/other")).toBe(true);
    expect(runsProxyOn("/maplibre-gl-worker.mjs")).toBe(false);
    expect(runsProxyOn("/images/logo/gms.png")).toBe(false);
  });
});

it("routes weather to the runtime backend without a session exchange or login redirect", () => {
  const response = proxy(
    new NextRequest("https://admin.test/_backend/weather/products?kind=marine")
  );
  expect(response.headers.get("x-middleware-rewrite")).toBe(
    "http://trusted-api:8000/api/v1/wxproducts/products?kind=marine"
  );
});
it("routes browser-session validation to FastAPI", () => {
  const response = proxy(
    new NextRequest("https://admin.test/_backend/browser-session")
  );
  expect(response.headers.get("x-middleware-rewrite")).toBe(
    "http://trusted-api:8000/api/v1/auth/browser/session"
  );
});

it("routes archive downloads to FastAPI without stripping their path", () => {
  const response = proxy(
    new NextRequest(
      "https://admin.test/_backend/wxwatch/images/cimss/chart.gif"
    )
  );
  expect(response.headers.get("x-middleware-rewrite")).toBe(
    "http://trusted-api:8000/api/v1/wxwatch/images/cimss/chart.gif"
  );
});

describe("the account of the page on a write through /_backend/", () => {
  const call = (path: string, method: string, account?: string) =>
    proxy(
      new NextRequest(`https://admin.test/_backend/${path}`, {
        headers: account ? { "x-page-account": account } : {},
        method,
      })
    );

  it.each([
    "weather/products",
    "weather/products/preview",
    "weather/aviation/drafts",
    "wxwatch/nhc/pulls",
  ])("passes %s on only when the page names it", async (path) => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const refused = call(path, method);
      expect(refused.status).toBe(409);
      expect(refused.headers.get("x-middleware-rewrite")).toBeNull();
      expect(await refused.json()).toEqual({
        detail: expect.stringContaining("reload the page"),
      });
      expect(
        call(path, method, "ann").headers.get("x-middleware-rewrite")
      ).toContain("http://trusted-api:8000/api/v1/");
    }
    expect(call(path, "GET").status).toBe(200);
  });
});

describe("address headers on the rewrites to FastAPI", () => {
  const paths = [
    "/_backend/browser-session",
    "/_backend/weather/products",
    "/_backend/wxwatch/assets/asset-1",
  ];
  const call = (path: string) =>
    proxy(
      new NextRequest(`https://admin.test${path}`, {
        headers: {
          "cf-connecting-ip": "198.51.100.9",
          cookie: "test-session=abc",
          "x-forwarded-for": "203.0.113.7, 198.51.100.9",
          "x-real-ip": "203.0.113.7",
        },
      })
    );

  it.each(paths)("sends only Cloudflare's address on a Worker: %s", (path) => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const { headers } = call(path);
    vi.unstubAllGlobals();

    const kept = headers.get("x-middleware-override-headers")?.split(",");
    expect(kept).not.toContain("x-forwarded-for");
    expect(kept).toContain("cookie");
    expect(headers.get("x-middleware-request-x-real-ip")).toBe("198.51.100.9");
  });

  it.each(paths)("drops both headers without Cloudflare's: %s", (path) => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const { headers } = proxy(
      new NextRequest(`https://admin.test${path}`, {
        headers: {
          cookie: "test-session=abc",
          "x-forwarded-for": "203.0.113.7",
          "x-real-ip": "203.0.113.7",
        },
      })
    );
    vi.unstubAllGlobals();

    const kept = headers.get("x-middleware-override-headers")?.split(",");
    expect(kept).toContain("cookie");
    expect(kept).not.toContain("x-forwarded-for");
    expect(kept).not.toContain("x-real-ip");
  });

  it.each(paths)(
    "leaves the headers to our own proxy elsewhere: %s",
    (path) => {
      expect(
        call(path).headers.get("x-middleware-override-headers")
      ).toBeNull();
    }
  );
});

describe("staff documentation", () => {
  it.each(["/docs", "/docs/pre-season/general"])(
    "sends a signed-out visitor of %s to sign-in and back",
    (path) => {
      expect(runsProxyOn(path)).toBe(true);
      const response = proxy(new NextRequest(`https://admin.test${path}`));
      expect(response.headers.get("location")).toBe(
        `https://admin.test/signin?returnTo=${encodeURIComponent(path)}`
      );
    }
  );
});

describe("single sign-on routes", () => {
  it("lets the start and callback routes through without a session", () => {
    for (const path of ["/auth/start", "/auth/callback"]) {
      const response = proxy(new NextRequest(`https://admin.test${path}`));
      expect(response.headers.get("location")).toBeNull();
    }
    const guarded = proxy(new NextRequest("https://admin.test/hr"));
    expect(guarded.headers.get("location")).toBe(
      "https://admin.test/signin?returnTo=%2Fhr"
    );
  });
});

const ALERT_ID = "11111111-2222-4333-8444-555555555555";
const CAP_ORIGIN = "https://cap.test";

function adminRequest(path: string, signedIn = false): NextRequest {
  const request = new NextRequest(`https://admin.test${path}`);
  if (signedIn) request.cookies.set("test-session", "staff");
  return request;
}

describe("retired /cap pages redirect to the CAP desk (#2277)", () => {
  it.each([
    ["/cap", "/desk"],
    ["/cap/admin/new", "/desk/new"],
    [`/cap/admin/${ALERT_ID}`, `/desk/alerts/${ALERT_ID}`],
    [
      "/cap/alerts/urn:example%2Fupdated",
      "/desk/alerts/by-identifier/urn%3Aexample%2Fupdated",
    ],
    ["/cap/profiles", "/desk/profiles"],
    ["/cap/settings", "/desk/settings"],
    ["/cap/areas", "/desk/areas"],
    ["/cap/feeds", "/desk/feeds"],
    ["/cap/import", "/desk/import"],
    ["/cap/audit", "/desk/audit"],
    ["/cap/integrations", "/desk/integrations"],
    ["/cap/other/subpage", "/desk"],
  ])("redirects %s to %s with HTTP 307", (from, to) => {
    const response = proxy(adminRequest(from));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(CAP_ORIGIN + to);
  });

  it("keeps the complete query string", () => {
    const query = "?page=2&tag=a%2Fb&tag=c";
    const response = proxy(adminRequest(`/cap/audit${query}`));
    expect(response.headers.get("location")).toBe(
      `${CAP_ORIGIN}/desk/audit${query}`
    );
  });

  it("answers 404, never a redirect to localhost, when no desk URL is set", () => {
    desk.url = undefined;
    try {
      for (const signedIn of [false, true]) {
        const response = proxy(adminRequest("/cap/profiles", signedIn));
        expect(response.status).toBe(404);
        expect(response.headers.get("location")).toBeNull();
      }
      expect(proxy(adminRequest("/capture")).status).not.toBe(404);
    } finally {
      desk.url = "https://cap.test/desk/";
    }
  });

  it("redirects a signed-in visitor the same way", () => {
    const response = proxy(adminRequest("/cap/profiles", true));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `${CAP_ORIGIN}/desk/profiles`
    );
  });

  it.each(["/hr/forms", "/wxwatch", "/wxproducts", "/salesbus", "/capture"])(
    "leaves the existing proxy behavior for %s",
    (path) => {
      expect(
        proxy(adminRequest(path, true)).headers.get("location")
      ).toBeNull();
      expect(proxy(adminRequest(path)).headers.get("location")).toBe(
        `https://admin.test/signin?returnTo=${encodeURIComponent(path)}`
      );
    }
  );
});

describe("cross-origin redirects are never a client fetch (#2348)", () => {
  function clientFetch(path: string, headers: Record<string, string> = {}) {
    return proxy(new NextRequest(`https://admin.test${path}`, { headers }));
  }

  it("answers a client fetch of a CAP desk address with a plain page", () => {
    for (const [path, headers] of [
      ["/cap/alerts/urn%3Aexample?_rsc=abc12", {}],
      ["/cap/profiles", { rsc: "1", "next-router-prefetch": "1" }],
      // All that Next leaves a proxy of a router fetch.
      ["/cap/areas", { "sec-fetch-dest": "empty" }],
    ] as const) {
      const response = clientFetch(path, headers);
      expect(response.status).toBe(204);
      expect(response.headers.get("location")).toBeNull();
      expect(response.body).toBeNull();
    }
    // A full page load still gets the redirect.
    expect(clientFetch("/cap/profiles").status).toBe(307);
  });

  it("answers a client fetch of sign-in with a plain page", () => {
    for (const path of ["/signin?returnTo=%2Fhr", "/auth/start?_rsc=abc12"]) {
      const response = clientFetch(path, { rsc: "1" });
      expect(response.status).toBe(204);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("keeps no-store on the plain answer", () => {
    const response = clientFetch("/signin?returnTo=%2Fhr", { rsc: "1" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("lets the expired sign-in page render on a client fetch", () => {
    const response = clientFetch("/signin?sign_in=expired", { rsc: "1" });
    expect(response.status).not.toBe(204);
  });

  it("leaves client fetches of other pages alone", () => {
    expect(
      clientFetch("/hr/forms", { rsc: "1" }).headers.get("location")
    ).toContain("/signin");
  });
});

it("lets the server decide between unlock and sign-in when there is a session", () => {
  const response = proxy(
    new NextRequest("https://admin.test/signin?returnTo=%2Fhr", {
      headers: { cookie: "test-session=abc" },
    })
  );
  expect(response.headers.get("location")).toBe(
    "https://admin.test/auth/start?returnTo=%2Fhr"
  );
});

it("sends signed-out /signin visitors to auth in one hop, keeping the return path and state cookie", () => {
  const response = proxy(
    new NextRequest("https://admin.test/signin?returnTo=%2Fcap%2Fprofiles")
  );
  expect(response.status).toBe(307);
  const location = new URL(response.headers.get("location") ?? "");
  expect(location.origin).toBe("https://auth.test");
  expect(location.pathname).toBe("/continue");
  expect(location.searchParams.get("app")).toBe("gaa-admin");
  expect(location.searchParams.get("state")).toMatch(STATE_SHAPE);
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("test-session_sso=");
  // The cookie value is the encoded return path, serialised once more.
  expect(cookie).toContain(
    encodeURIComponent(encodeURIComponent("/cap/profiles"))
  );
  expect(cookie).toContain("Path=/auth");
});

it("serves the expired sign-in page instead of starting another sign-in", () => {
  const response = proxy(
    new NextRequest("https://admin.test/signin?sign_in=expired&returnTo=%2Fhr")
  );
  // NextResponse.next(): no redirect, no state cookie, so the page can render
  // "Sign-in did not finish" without looping between auth and the callback.
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  expect(response.headers.get("set-cookie")).toBeNull();
});
