import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({
  set: vi.fn(),
  values: new Map<string, string>(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = jar.values.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: jar.set,
    }),
}));

import { startAppSignIn } from "../app-sign-in";
import {
  clearSessionCookieOnResponse,
  readSessionCookie,
  writeSessionCookie,
  writeSessionCookieOnResponse,
} from "../auth-api-fetch";
import { getRequestOrigin, isSameOrigin } from "../auth-redirect";
import { BARE_COOKIE_READ_UNTIL } from "../session-cookie";

const config = {
  appName: "hr",
  authApiBaseUrl: "http://api.test",
  authApiPrefix: "/api/v1",
  authAppUrl: "https://auth.barrels.test",
  sessionCookieName: "hr_session",
};
const HOST_NAME = "__Host-hr_session";
const EXPIRES = "2030-01-01T00:00:00Z";

beforeEach(() => {
  jar.values.clear();
  jar.set.mockReset();
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 24) });
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the session cookie of a deployed app", () => {
  it("is written as __Host-, Secure, Path=/ and no Domain", async () => {
    const response = NextResponse.json({});
    writeSessionCookieOnResponse(config, response, "token", EXPIRES);
    expect(response.cookies.get(HOST_NAME)).toMatchObject({
      value: "token",
      path: "/",
      secure: true,
      httpOnly: true,
    });
    expect(response.cookies.get(HOST_NAME)?.domain).toBeUndefined();
    expect(response.cookies.get("hr_session")?.value).toBe("");

    await writeSessionCookie(config, "token", EXPIRES);
    expect(jar.set.mock.calls.map(([name, value]) => [name, value])).toEqual([
      [HOST_NAME, "token"],
      ["hr_session", ""],
    ]);
  });

  it("wins over the bare name", async () => {
    jar.values.set("hr_session", "bare").set(HOST_NAME, "host");
    expect(await readSessionCookie(config)).toBe("host");
    jar.values.set(HOST_NAME, "");
    expect(await readSessionCookie(config)).toBeNull();
  });

  it("is not replaced by the bare name after the cut-off", async () => {
    jar.values.set("hr_session", "bare");
    expect(await readSessionCookie(config)).toBe("bare");
    vi.setSystemTime(BARE_COOKIE_READ_UNTIL);
    expect(await readSessionCookie(config)).toBeNull();
  });

  it("is cleared under both names", () => {
    const response = NextResponse.json({});
    clearSessionCookieOnResponse(config, response);
    for (const name of [HOST_NAME, "hr_session"]) {
      expect(response.cookies.get(name)).toMatchObject({
        value: "",
        maxAge: 0,
        path: "/",
        secure: true,
      });
    }
  });

  it("keeps the sign-in state under __Host- with Path=/", () => {
    const response = startAppSignIn(
      config,
      new NextRequest("https://hr.barrels.test/auth/start")
    );
    expect(response.cookies.getAll().map((cookie) => cookie.name)).toEqual([
      "__Host-hr_session_sso",
    ]);
    expect(response.cookies.get("__Host-hr_session_sso")).toMatchObject({
      path: "/",
      secure: true,
    });
  });
});

describe("a deployed app and a request without a Host", () => {
  it("has no origin to give and accepts no origin", () => {
    expect(() => getRequestOrigin(new Headers())).toThrow("no Host");
    expect(isSameOrigin(new Headers({ origin: "http://localhost:3000" }))).toBe(
      false
    );
  });
});

describe("in development", () => {
  it("keeps the bare name", async () => {
    vi.stubEnv("NODE_ENV", "development");
    jar.values.set("hr_session", "bare");
    vi.setSystemTime(BARE_COOKIE_READ_UNTIL + 1);
    expect(await readSessionCookie(config)).toBe("bare");
    const response = NextResponse.json({});
    writeSessionCookieOnResponse(config, response, "token", EXPIRES);
    expect(response.cookies.getAll().map((cookie) => cookie.name)).toEqual([
      "hr_session",
    ]);
  });
});
