import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSharedSignInUrl,
  getRequestOrigin,
  getSafeLocalReturnTo,
  isSameOrigin,
} from "../auth-redirect";

describe("getSafeLocalReturnTo", () => {
  it("returns null for null/undefined/empty", () => {
    expect(getSafeLocalReturnTo(null)).toBeNull();
    expect(getSafeLocalReturnTo(undefined)).toBeNull();
    expect(getSafeLocalReturnTo("")).toBeNull();
    expect(getSafeLocalReturnTo("   ")).toBeNull();
  });

  it("returns null for non-path values", () => {
    expect(getSafeLocalReturnTo("https://evil.com")).toBeNull();
    expect(getSafeLocalReturnTo("evil.com/path")).toBeNull();
  });

  it("returns null for protocol-relative URLs", () => {
    expect(getSafeLocalReturnTo("//evil.com")).toBeNull();
  });

  it("rejects paths that the URL parser resolves to another host", () => {
    expect(getSafeLocalReturnTo("/\\evil.com/path")).toBeNull();
    expect(getSafeLocalReturnTo("/\n/evil.com/path")).toBeNull();
  });

  it("returns valid local paths unchanged", () => {
    expect(getSafeLocalReturnTo("/dashboard")).toBe("/dashboard");
    expect(getSafeLocalReturnTo("/a/b/c?q=1")).toBe("/a/b/c?q=1");
  });
});

describe("getRequestOrigin", () => {
  it("prefers x-forwarded-host over host in development", () => {
    const h = new Headers({
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
      host: "internal-host",
    });
    expect(getRequestOrigin(h)).toBe("https://app.example.com");
  });

  it("falls back to host header", () => {
    const h = new Headers({ host: "app.example.com" });
    expect(getRequestOrigin(h)).toBe("https://app.example.com");
  });

  it("uses http for localhost", () => {
    const h = new Headers({ host: "localhost:3000" });
    expect(getRequestOrigin(h)).toBe("http://localhost:3000");
  });

  it("returns localhost default when no host header present", () => {
    expect(getRequestOrigin(new Headers())).toBe("http://localhost:3000");
  });
});

describe("getRequestOrigin in a deployed app behind our proxy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const headers = (extra: Record<string, string>) =>
    new Headers({ host: "account.example.com", ...extra });

  it("names only the host the request was routed to", () => {
    vi.stubEnv("NODE_ENV", "production");
    const h = headers({
      "x-forwarded-host": "elsewhere.example.net",
      "x-forwarded-proto": "https",
    });
    expect(getRequestOrigin(h)).toBe("https://account.example.com");
    expect(
      isSameOrigin(
        headers({
          "x-forwarded-host": "elsewhere.example.net",
          origin: "https://elsewhere.example.net",
        })
      )
    ).toBe(false);
  });

  it("ignores a forwarded scheme that is not http or https", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(
      getRequestOrigin(headers({ "x-forwarded-proto": "javascript" }))
    ).toBe("https://account.example.com");
  });
});

describe("buildSharedSignInUrl", () => {
  const config = {
    appName: "wxwatch",
    authAppUrl: "https://auth.weather.gd",
    authApiBaseUrl: "https://api.weather.gd",
    authApiPrefix: "/api/v1",
    sessionCookieName: "grenmet_session",
  };

  it("sets app and returnTo params", () => {
    const url = new URL(
      buildSharedSignInUrl(config, {
        origin: "https://wxwatch.weather.gd",
        returnTo: "/forecast",
      })
    );
    expect(url.origin).toBe("https://auth.weather.gd");
    expect(url.searchParams.get("app")).toBe("wxwatch");
    expect(url.searchParams.get("returnTo")).toBe(
      "https://wxwatch.weather.gd/forecast"
    );
  });

  it("defaults returnTo to / when null", () => {
    const url = new URL(
      buildSharedSignInUrl(config, {
        origin: "https://wxwatch.weather.gd",
        returnTo: null,
      })
    );
    expect(url.searchParams.get("returnTo")).toBe(
      "https://wxwatch.weather.gd/"
    );
  });

  it("rejects unsafe returnTo and falls back to /", () => {
    const url = new URL(
      buildSharedSignInUrl(config, {
        origin: "https://wxwatch.weather.gd",
        returnTo: "//evil.com",
      })
    );
    expect(url.searchParams.get("returnTo")).toBe(
      "https://wxwatch.weather.gd/"
    );
  });

  it("does not send a backslash redirect to an external host", () => {
    const url = new URL(
      buildSharedSignInUrl(config, {
        origin: "https://wxwatch.weather.gd",
        returnTo: "/\\evil.com/path",
      })
    );
    expect(url.searchParams.get("returnTo")).toBe(
      "https://wxwatch.weather.gd/"
    );
  });
});

describe("getRequestOrigin on Cloudflare Workers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores forwarded host and proto, which the visitor controls", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const h = new Headers({
      "x-forwarded-host": "evil.example.net",
      "x-forwarded-proto": "http",
      host: "account.example.com",
    });
    expect(getRequestOrigin(h)).toBe("https://account.example.com");
  });
});

describe("isSameOrigin", () => {
  it("accepts this host's own origin", () => {
    const h = new Headers({
      host: "app.example.com",
      origin: "https://app.example.com",
    });
    expect(isSameOrigin(h)).toBe(true);
  });

  it("refuses a sibling host on the same site", () => {
    const h = new Headers({
      host: "app.example.com",
      origin: "https://evil.example.com",
    });
    expect(isSameOrigin(h)).toBe(false);
  });

  it("refuses a missing Origin", () => {
    expect(isSameOrigin(new Headers({ host: "app.example.com" }))).toBe(false);
  });
});
