import {
  ENFORCED_APPS,
  scriptNonceFromHeaders,
} from "@barrelsgd/ui/lib/content-security-policy";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bookingLinkExists } from "@/lib/booking-link-exists";
import { storefrontExists } from "@/lib/storefront-exists";
import { NOT_FOUND_PATH, PRIVATE_NO_STORE, proxy } from "@/proxy";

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
vi.mock("@/lib/storefront-exists", () => ({ storefrontExists: vi.fn() }));
vi.mock("@/lib/booking-link-exists", () => ({ bookingLinkExists: vi.fn() }));
const exists = vi.mocked(storefrontExists);
const linkExists = vi.mocked(bookingLinkExists);

function request(path: string, cookie?: string, extra: HeadersInit = {}) {
  const headers = new Headers(extra);
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return new NextRequest(`http://localhost:3015${path}`, { headers });
}

/** Where a rewrite sends the request, or null when the proxy did not rewrite. */
function rewrittenTo(response: Response): string | null {
  const target = response.headers.get("x-middleware-rewrite");
  return target ? new URL(target).pathname : null;
}

beforeEach(() => {
  exists.mockReset();
  exists.mockResolvedValue(true);
  linkExists.mockReset();
  linkExists.mockResolvedValue(true);
});

describe("proxy", () => {
  it("lets visitors read public pages and start sign-in", async () => {
    for (const path of [
      "/",
      "/signin",
      "/auth/start",
      "/api/health",
      "/some-business",
    ]) {
      expect((await proxy(request(path))).status).toBe(200);
    }
  });

  it("sends signed-out visitors from /studio to sign-in with the path kept", async () => {
    const response = await proxy(request("/studio/settings?tab=hours"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe(
      "/studio/settings?tab=hours"
    );
  });

  it("sends signed-out visitors from the studio screens to sign-in", async () => {
    for (const path of [
      "/studio",
      "/studio/sea-salt/agenda?view=week",
      "/studio/sea-salt/bookings/abc",
    ]) {
      const response = await proxy(request(path));
      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location") ?? "").pathname).toBe(
        "/signin"
      );
    }
  });

  it("does not treat a business slug that starts with studio as staff", async () => {
    expect((await proxy(request("/studiobarber"))).status).toBe(200);
  });

  it("lets a request with a session cookie through to /studio", async () => {
    const response = await proxy(request("/studio", "bookings_session=abc"));
    expect(response.status).toBe(200);
  });
});

describe("proxy: pages that carry a person's details", () => {
  it("marks a response to a request with the session cookie private and not storable", async () => {
    for (const path of ["/sea-salt", "/studio", "/sea-salt/booking/tok"]) {
      const response = await proxy(request(path, "bookings_session=abc"));
      expect(response.headers.get("cache-control"), path).toBe(
        PRIVATE_NO_STORE
      );
    }
    // Also when the proxy answers a 404 itself.
    exists.mockResolvedValue(false);
    const missing = await proxy(request("/gone", "bookings_session=abc"));
    expect(missing.headers.get("cache-control")).toBe(PRIVATE_NO_STORE);
  });

  it("leaves a guest's page headers alone", async () => {
    for (const path of ["/", "/sea-salt", "/sea-salt/booking/tok"]) {
      const response = await proxy(request(path));
      expect(response.headers.get("cache-control"), path).toBeNull();
    }
  });

  it("adds nothing to the sign-in redirect of a signed-out request", async () => {
    const response = await proxy(request("/studio"));
    expect(response.status).toBe(307);
    expect(response.headers.get("cache-control")).toBeNull();
  });
});

describe("proxy: booking addresses with no business", () => {
  it("answers an unknown business with the not-found page, status 404", async () => {
    exists.mockResolvedValue(false);
    const response = await proxy(request("/this-page-does-not-exist"));
    expect(response.status).toBe(404);
    expect(rewrittenTo(response)).toBe(NOT_FOUND_PATH);
    expect(exists).toHaveBeenCalledWith(
      "this-page-does-not-exist",
      expect.anything()
    );
  });

  it("answers a path that cannot be a business without asking the API", async () => {
    for (const path of ["/Not-A-Slug", "/-bad-", "/a_b"]) {
      const response = await proxy(request(path));
      expect(response.status).toBe(404);
      expect(rewrittenTo(response)).toBe(NOT_FOUND_PATH);
    }
    expect(exists).not.toHaveBeenCalled();
  });

  it("lets a business with a booking page through", async () => {
    const response = await proxy(request("/sea-salt"));
    expect(response.status).toBe(200);
    expect(rewrittenTo(response)).toBeNull();
  });

  it("lets the page decide when the API cannot answer", async () => {
    exists.mockResolvedValue(null);
    const response = await proxy(request("/sea-salt"));
    expect(response.status).toBe(200);
    expect(rewrittenTo(response)).toBeNull();
  });

  it("leaves client navigations, files, deeper paths and app routes to the routes", async () => {
    exists.mockResolvedValue(false);
    for (const [path, headers] of [
      ["/gone-business", { RSC: "1" }],
      ["/robots.txt", {}],
      ["/gone-business/booking/abc/ics", {}],
      ["/gone-business/booking", {}],
      ["/gone-business/booking/a.b", {}],
      ["/signin", {}],
      ["/", {}],
    ] as const) {
      const response = await proxy(request(path, undefined, headers));
      expect(response.status, path).toBe(200);
      expect(rewrittenTo(response), path).toBeNull();
    }
    expect(exists).not.toHaveBeenCalled();
    expect(linkExists).not.toHaveBeenCalled();
  });
});

describe("proxy: manage links that lead nowhere", () => {
  const link = "/sea-salt/booking/dead-token";

  it("keeps the address and the page, and sets status 404, for an unknown token", async () => {
    linkExists.mockResolvedValue(false);
    const response = await proxy(request(link));
    expect(response.status).toBe(404);
    expect(rewrittenTo(response)).toBe(link);
    expect(linkExists).toHaveBeenCalledWith(
      "dead-token",
      expect.anything(),
      "sea-salt"
    );
  });

  it("lets a live link through to the manage page", async () => {
    const response = await proxy(request(link));
    expect(response.status).toBe(200);
    expect(rewrittenTo(response)).toBeNull();
  });

  it("lets the page decide when the API cannot answer", async () => {
    linkExists.mockResolvedValue(null);
    const response = await proxy(request(link));
    expect(response.status).toBe(200);
    expect(rewrittenTo(response)).toBeNull();
  });

  it("answers the plain not-found page when the business has no booking page", async () => {
    exists.mockResolvedValue(false);
    const response = await proxy(request(link));
    expect(response.status).toBe(404);
    expect(rewrittenTo(response)).toBe(NOT_FOUND_PATH);
    expect(linkExists).not.toHaveBeenCalled();
  });

  it("answers the plain not-found page for a slug that cannot be a business", async () => {
    const response = await proxy(request("/Not-A-Slug/booking/abc"));
    expect(response.status).toBe(404);
    expect(rewrittenTo(response)).toBe(NOT_FOUND_PATH);
    expect(exists).not.toHaveBeenCalled();
    expect(linkExists).not.toHaveBeenCalled();
  });

  it("leaves client navigations and other methods to the page", async () => {
    linkExists.mockResolvedValue(false);
    const navigation = await proxy(request(link, undefined, { RSC: "1" }));
    expect(navigation.status).toBe(200);
    const post = await proxy(
      new NextRequest(`http://localhost:3015${link}`, { method: "POST" })
    );
    expect(post.status).toBe(200);
    expect(linkExists).not.toHaveBeenCalled();
  });

  it("leaves the install manifest and icons alone: no sign-in, no business lookup", async () => {
    for (const path of [
      "/studio-manifest.webmanifest",
      "/studio-icons/icon-192.png",
    ]) {
      const response = await proxy(request(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
      expect(rewrittenTo(response), path).toBeNull();
    }
    expect(exists).not.toHaveBeenCalled();
    expect(linkExists).not.toHaveBeenCalled();
  });
});

describe("proxy: sign-in is never a client fetch (#2348)", () => {
  it("answers a client fetch of sign-in with a plain page so Next loads it in full", async () => {
    for (const [path, headers] of [
      ["/signin?returnTo=%2Fstudio%2Fsignup", { rsc: "1" }],
      ["/auth/start?returnTo=%2Fstudio%2Fsignup&_rsc=abc12", {}],
      [
        "/auth/start?returnTo=%2Fstudio",
        { rsc: "1", "next-router-prefetch": "1" },
      ],
    ] as const) {
      const response = await proxy(request(path, undefined, headers));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toContain("text/plain");
      expect(response.headers.get("x-middleware-next")).toBeNull();
    }
  });

  it("lets a full page load of sign-in through to the redirect", async () => {
    const response = await proxy(request("/auth/start?returnTo=%2Fstudio"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("leaves client fetches of other pages to the routes", async () => {
    const response = await proxy(request("/", undefined, { rsc: "1" }));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});

const SCRIPT_NONCE = /'nonce-([A-Za-z0-9+/=]+)'/u;

describe("proxy content security policy (nonce, #2348)", () => {
  async function production(
    path: string,
    cookie?: string,
    extra: HeadersInit = {}
  ) {
    mode.nodeEnv = "production";
    try {
      return await proxy(request(path, cookie, extra));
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

  it("enforces the nonce policy (the report copy needs a Sentry DSN)", async () => {
    expect(ENFORCED_APPS.has("bookings")).toBe(true);
    const response = await production("/sea-salt");
    const enforcing = response.headers.get("content-security-policy");
    expect(enforcing).toContain("script-src");
    expect(enforcing).not.toContain("report-uri");
  });

  it("sets a fresh nonce per request and no unsafe-inline in script-src", async () => {
    const [a, b] = [
      await production("/sea-salt"),
      await production("/sea-salt"),
    ].map((response) =>
      scriptSrc(response.headers.get("content-security-policy"))
    );
    const nonceA = SCRIPT_NONCE.exec(a ?? "")?.[1];
    const nonceB = SCRIPT_NONCE.exec(b ?? "")?.[1];
    expect(nonceA).toBeTruthy();
    expect(nonceA).not.toBe(nonceB);
    expect(a).toContain("'strict-dynamic'");
    expect(a).not.toContain("unsafe-inline");
    expect(a).not.toContain("unsafe-eval");
  });

  it("forwards the nonce to Next on the request, for every kind of answer", async () => {
    exists.mockResolvedValue(true);
    for (const path of ["/", "/sea-salt", "/studio"]) {
      const response = await production(path, "bookings_session=abc");
      expect(
        response.headers.get("x-middleware-request-content-security-policy"),
        path
      ).toBe(response.headers.get("content-security-policy"));
    }
    // A rewrite to the not-found page (status 404) is rendered by Next too.
    exists.mockResolvedValue(false);
    const missing = await production("/gone");
    expect(missing.status).toBe(404);
    expect(
      missing.headers.get("x-middleware-request-content-security-policy")
    ).toContain("'nonce-");
    // The dead manage link is a rewrite to itself.
    exists.mockResolvedValue(true);
    linkExists.mockResolvedValue(false);
    const dead = await production("/sea-salt/booking/tok");
    expect(dead.status).toBe(404);
    expect(
      dead.headers.get("x-middleware-request-content-security-policy")
    ).toContain("'nonce-");
  });

  it("drops a client-sent CSP request header so it cannot pick the nonce", async () => {
    const spoof = "script-src 'nonce-c3Bvb2ZlZA==' 'unsafe-inline'";
    const response = await production("/sea-salt", undefined, {
      "content-security-policy": spoof,
      "content-security-policy-report-only": spoof,
    });
    const forwarded = new Headers();
    for (const name of (
      response.headers.get("x-middleware-override-headers") ?? ""
    )
      .split(",")
      .filter(Boolean)) {
      forwarded.set(
        name,
        response.headers.get(`x-middleware-request-${name}`) ?? ""
      );
    }
    expect(forwarded.get("content-security-policy")).not.toContain(
      "c3Bvb2ZlZA=="
    );
    expect(forwarded.get("content-security-policy-report-only")).toBeNull();
    const nonce = scriptNonceFromHeaders(forwarded);
    expect(nonce).toBeTruthy();
    expect(nonce).not.toBe("c3Bvb2ZlZA==");
    expect(JSON.stringify([...forwarded.entries()])).not.toContain(
      "c3Bvb2ZlZA=="
    );
  });

  it("marks pages no-transform, and keeps private no-store for a signed-in request", async () => {
    const guest = await production("/sea-salt");
    expect(guest.headers.get("cache-control")).toContain("no-transform");
    const signedIn = await production("/studio", "bookings_session=abc");
    expect(signedIn.headers.get("cache-control")).toBe(
      `${PRIVATE_NO_STORE}, no-transform`
    );
  });

  it("leaves the caching of route handlers alone, signed in or not (#3462)", async () => {
    for (const path of [
      "/files/0b9f6f55",
      "/studio-manifest.webmanifest",
      "/robots.txt",
      "/sitemap.xml",
      "/llms.txt",
      "/sea-salt/booking/tok/ics",
      "/csp-report",
      "/api/health",
      "/studio-icons/icon-192.png",
      "/studio-icons/apple-touch-icon.png",
    ]) {
      for (const cookie of [undefined, "bookings_session=abc"]) {
        const response = await production(path, cookie);
        expect(response.headers.get("cache-control"), path).toBeNull();
        expect(
          response.headers.get("content-security-policy"),
          path
        ).toBeTruthy();
      }
    }
  });

  it("treats a dotted signed-token page and a business named ics as documents", async () => {
    for (const path of [
      "/reminders/stop/v1.0a1b2c.1790000000.tag9",
      "/waitlist/leave/v1.0a1b2c.1790000000.tag9",
      "/sea-salt/booking/v1.0a1b2c.1790000000.tag9",
      "/ics",
      "/ics/booking/tok",
      "/sea-salt/booking/tok/ics/extra",
      "/Not-A-Slug/booking/tok/ics",
      "/studio-icons",
      "/studio-icons/sub/icon.png",
    ]) {
      const guest = await production(path);
      expect(guest.headers.get("cache-control"), path).toContain(
        "no-transform"
      );
      const signedIn = await production(path, "bookings_session=abc");
      expect(signedIn.headers.get("cache-control"), path).toBe(
        `${PRIVATE_NO_STORE}, no-transform`
      );
    }
  });

  it("keeps a studio page that looks like an ics path a document (#3489)", async () => {
    const response = await production(
      "/studio/booking/bookings/ics",
      "bookings_session=abc"
    );
    expect(response.headers.get("cache-control")).toBe(
      `${PRIVATE_NO_STORE}, no-transform`
    );
  });

  it("keeps a client fetch of sign-in a plain page, with the policy", async () => {
    const response = await production("/signin", undefined, { rsc: "1" });
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("content-security-policy")).toContain(
      "'nonce-"
    );
  });

  it("sends no policy outside production (Next dev needs eval)", async () => {
    const response = await proxy(request("/sea-salt"));
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(
      response.headers.get("x-middleware-request-content-security-policy")
    ).toBeNull();
  });
});

describe("a deployed app's session cookie", () => {
  it("is read under its __Host- name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    mode.nodeEnv = "production";
    const response = await proxy(
      request("/studio", "__Host-bookings_session=abc")
    );
    expect(response.headers.get("location")).toBeNull();
    vi.unstubAllEnvs();
  });
});
