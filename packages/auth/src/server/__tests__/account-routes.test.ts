import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        jar.has(name) ? { name, value: jar.get(name) } : undefined,
      set: () => undefined,
    }),
}));

import {
  accountStatusResponse,
  browserSignOutResponse,
  refuseSignOutOfOther,
  signOutOfAllAppsResponse,
  signOutResponse,
} from "../account-routes";

const config = {
  appName: "weather",
  authApiBaseUrl: "http://api.test",
  authApiPrefix: "/api/v1",
  authAppUrl: "https://auth.barrels.test",
  sessionCookieName: "weather_session",
};

function request(
  cookie = "",
  init: { method?: string; headers?: Record<string, string> } = {}
) {
  return new NextRequest("https://weather.barrels.test/auth/me", {
    method: init.method,
    headers: { cookie, ...init.headers },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  jar.clear();
});

describe("browserSignOutResponse", () => {
  it("reports an unconfirmed sign-out, clears this cookie and sends the person to retry", async () => {
    jar.set("weather_session", "secret");
    const error = new Error("offline");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(error);
    const reportError = vi.fn();
    const response = await browserSignOutResponse(config, {
      signedOutUrl: "https://auth.barrels.test/signed-out",
      reportError,
    });
    expect(reportError).toHaveBeenCalledWith(error, "weather-logout");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=weather&done=not-ended"
    );
    expect(response.cookies.get("weather_session")?.maxAge).toBe(0);
  });
});

describe("accountStatusResponse", () => {
  it("answers signed-out visitors without calling the API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await accountStatusResponse(config, request());
    expect(await response.json()).toEqual({ signedIn: false });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the account and shows the sign-in notice once", async () => {
    jar.set("weather_session", "secret");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        access_token: "t",
        token_type: "bearer",
        access_token_expires_at: "2030-01-01T00:00:00Z",
        session_expires_at: "2030-02-01T00:00:00Z",
        session: {
          id: "0b1f7c9e-0000-4000-8000-000000000001",
          user_id: "0b1f7c9e-0000-4000-8000-000000000002",
          client_type: "web",
          app_name: "weather",
          user_agent: null,
          ip_address: null,
          expires_at: "2030-02-01T00:00:00Z",
          last_used_at: "2030-01-01T00:00:00Z",
          revoked_at: null,
          created_at: "2030-01-01T00:00:00Z",
          updated_at: "2030-01-01T00:00:00Z",
        },
        user: {
          id: "0b1f7c9e-0000-4000-8000-000000000002",
          email: "kezia@example.com",
          full_name: "Kezia Mitchell",
          is_active: true,
          is_superuser: false,
        },
      })
    );
    const response = await accountStatusResponse(
      config,
      request("weather_session=secret; weather_session_notice=1")
    );
    expect(await response.json()).toEqual({
      signedIn: true,
      name: "Kezia Mitchell",
      email: "kezia@example.com",
      accountId: "0b1f7c9e-0000-4000-8000-000000000002",
      accountUrl: "https://auth.barrels.test",
      notice: true,
    });
    expect(response.cookies.get("weather_session_notice")?.value).toBe("");
  });

  it("clears a revoked session", async () => {
    jar.set("weather_session", "revoked");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ detail: "Invalid session" }, { status: 401 })
    );
    const response = await accountStatusResponse(config, request());
    expect(await response.json()).toEqual({ signedIn: false });
    expect(response.cookies.get("weather_session")?.value).toBe("");
  });
});

describe("signOutResponse", () => {
  function press(body?: FormData) {
    // In a container the request's URL is the server's bind address.
    return new NextRequest("https://0.0.0.0:3000/auth/logout", {
      body,
      method: "POST",
      headers: {
        host: "weather.barrels.test",
        origin: "https://weather.barrels.test",
      },
    });
  }

  it("refuses cross-site requests", async () => {
    const response = await signOutResponse(
      config,
      request("", { method: "POST", headers: { origin: "https://evil.test" } })
    );
    expect(response.status).toBe(403);
  });

  it("says when nobody confirmed it, and keeps the cookie for another try", async () => {
    jar.set("weather_session", "secret");
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ detail: "Down" }, { status: 503 }))
    );
    const response = await signOutResponse(config, press());
    expect(response.status).toBe(502);
    expect(response.cookies.get("weather_session")).toBeUndefined();
  });

  it("ends nothing for a page that was opened for another account", async () => {
    jar.set("weather_session", "secret");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() =>
        Promise.resolve(stateOf("0b1f7c9e-0000-4000-8000-000000000009"))
      );
    const body = new FormData();
    body.set("account", "0b1f7c9e-0000-4000-8000-000000000002");
    const response = await signOutResponse(config, press(body));
    expect(response.status).toBe(409);
    for (const [url] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("logout");
    }
  });

  it("names auth's page when this app had no sign-in left to end", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await signOutResponse(config, press());
    expect(await response.json()).toEqual({
      check: "https://auth.barrels.test/signed-out?app=weather",
      ok: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ends the sign-in of this browser and clears its cookie", async () => {
    jar.set("weather_session", "secret");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ message: "ok" }));
    const response = await signOutResponse(config, press());
    expect(response.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://api.test/api/v1/auth/sessions/logout"
    );
    // The person pressed Sign out: every app in this browser, no other device.
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      session_token: "secret",
      this_device: true,
    });
    expect(response.cookies.get("weather_session")?.value).toBe("");
  });
});

/** What the API says about the locked session of a staff app. */
function stateOf(account: string) {
  return Response.json({
    account,
    ends_in_seconds: 3600,
    locks_in_seconds: 0,
    name: "Kezia Mitchell",
    passkey: false,
    password: true,
    status: "locked",
  });
}

/** What the API answers for the open session of an account. */
function sessionOf(signedIn: string) {
  return Response.json({
    access_token: "t",
    token_type: "bearer",
    access_token_expires_at: "2030-01-01T00:00:00Z",
    session_expires_at: "2030-02-01T00:00:00Z",
    session: {
      id: "0b1f7c9e-0000-4000-8000-000000000001",
      user_id: signedIn,
      client_type: "web",
      app_name: "weather",
      user_agent: null,
      ip_address: null,
      expires_at: "2030-02-01T00:00:00Z",
      last_used_at: "2030-01-01T00:00:00Z",
      revoked_at: null,
      created_at: "2030-01-01T00:00:00Z",
      updated_at: "2030-01-01T00:00:00Z",
    },
    user: {
      id: signedIn,
      email: "kezia@example.com",
      full_name: "Kezia Mitchell",
      is_active: true,
      is_superuser: false,
    },
  });
}

describe("refuseSignOutOfOther", () => {
  const ANN = "0b1f7c9e-0000-4000-8000-000000000002";
  const BEN = "0b1f7c9e-0000-4000-8000-000000000009";
  const press = (account: string) =>
    refuseSignOutOfOther(
      config,
      new Request("http://web:3000/auth/logout", {
        body: new URLSearchParams({ account }),
        method: "POST",
      })
    );

  it("ends nothing for a page of another account, and says so", async () => {
    jar.set("weather_session", "secret");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(stateOf(BEN));
    const response = await press(ANN);
    expect(response?.status).toBe(409);
    expect(await response?.text()).toContain("Nobody was signed out");
  });

  it.each([
    ["the person of the page", ANN, () => stateOf(ANN)],
    ["a page that names nobody", "", () => stateOf(BEN)],
    [
      "a session that is over",
      ANN,
      () => Response.json({ detail: "x" }, { status: 401 }),
    ],
    ["an outage", ANN, () => Response.json({ detail: "x" }, { status: 503 })],
  ])("lets %s sign out", async (_, account, answer) => {
    jar.set("weather_session", "secret");
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(answer())
    );
    expect(await press(account)).toBeNull();
  });
  // An everyday app has no lock, so the API has no state for it (404).
  it.each([
    ["refuses a page of another account", ANN, 409],
    ["lets the person of the page sign out", BEN, undefined],
  ])("%s in an everyday app", async (_, account, status) => {
    jar.set("weather_session", "secret");
    vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
      Promise.resolve(
        String(input).endsWith("/access-token")
          ? sessionOf(BEN)
          : Response.json({ detail: "x" }, { status: 404 })
      )
    );
    expect((await press(account))?.status).toBe(status);
  });
});

describe("signOutOfAllAppsResponse", () => {
  const ANN = "0b1f7c9e-0000-4000-8000-000000000002";
  const BEN = "0b1f7c9e-0000-4000-8000-000000000009";
  const ORIGIN = "https://weather.barrels.test";

  /** The API with `signedIn` holding the session; lists the sign-outs it got. */
  function api(
    signedIn: string | number,
    logoutAllStatus = 200,
    lockedFor: string | null = null,
    logoutStatus = 200
  ) {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const path = new URL(String(input)).pathname.split("/sessions/")[1] ?? "";
      if (path === "state") {
        return Promise.resolve(
          lockedFor
            ? stateOf(lockedFor)
            : Response.json({ detail: "x" }, { status: 404 })
        );
      }
      if (path !== "access-token") {
        calls.push(path);
        const status = path === "logout-all" ? logoutAllStatus : logoutStatus;
        return Promise.resolve(Response.json({ message: "x" }, { status }));
      }
      if (typeof signedIn === "number") {
        return Promise.resolve(
          Response.json({ detail: "x" }, { status: signedIn })
        );
      }
      return Promise.resolve(sessionOf(signedIn));
    });
    return calls;
  }

  function press(body: BodyInit | null, origin: string | null = ORIGIN) {
    return signOutOfAllAppsResponse(
      config,
      new Request("http://web:3000/auth/logout-all", {
        body,
        headers: {
          host: "weather.barrels.test",
          ...(origin ? { origin } : {}),
        },
        method: "POST",
      }),
      {
        signedOutUrl: ({ all }) =>
          `https://auth.barrels.test/signed-out${all ? "?all=1" : ""}`,
      }
    );
  }
  const drawnFor = (account: string) => new URLSearchParams({ account });
  const cookieCleared = (response: Response) =>
    (response.headers.get("set-cookie") ?? "").includes("weather_session=;");

  it("ends every session of the account the page was drawn for", async () => {
    jar.set("weather_session", "secret");
    const calls = api(ANN);
    const response = await press(drawnFor(ANN));
    expect(calls).toEqual(["logout-all"]);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?all=1"
    );
    expect(cookieCleared(response)).toBe(true);
  });

  it("ends nothing for a page of another account, and says so", async () => {
    jar.set("weather_session", "secret");
    const calls = api(ANN);
    const response = await press(drawnFor(BEN));
    expect(calls).toEqual([]);
    // Said here: auth's page may be of a release that would call this a sign-out.
    expect(response.status).toBe(409);
    expect(response.headers.has("location")).toBe(false);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toContain("<h1>Nobody was signed out</h1>");
    expect(response.headers.has("set-cookie")).toBe(false);
  });

  it("ends nothing when the other account is locked", async () => {
    jar.set("weather_session", "secret");
    const calls = api(401, 200, ANN);
    expect((await press(drawnFor(BEN))).status).toBe(409);
    expect(calls).toEqual([]);
  });

  // A page from before an update: somebody who signs out must not stay signed in.
  it.each([
    ["names no account", drawnFor("")],
    ["sends no form", null],
  ])("signs out here only when the page %s", async (_, body) => {
    jar.set("weather_session", "secret");
    const calls = api(ANN);
    const response = await press(body);
    expect(calls).toEqual(["logout"]);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
    expect(cookieCleared(response)).toBe(true);
  });

  it.each([
    ["the session has ended", 401, 200, ["logout"]],
    ["the cookie holds no session", 422, 200, ["logout"]],
    ["this sign-in may not use the app", 403, 200, ["logout"]],
    ["the session ends meanwhile", ANN, 401, ["logout-all", "logout"]],
  ])(
    "signs out here only, and says so, when %s",
    async (_, signedIn, logoutAllStatus, expected) => {
      jar.set("weather_session", "secret");
      const calls = api(signedIn, logoutAllStatus);
      const response = await press(drawnFor(ANN));
      expect(calls).toEqual(expected);
      expect(response.headers.get("location")).toBe(
        "https://auth.barrels.test/signed-out"
      );
      expect(cookieCleared(response)).toBe(true);
    }
  );

  it.each([
    ["the API can't say who is signed in", 503, 200, []],
    ["ending every session fails", ANN, 503, ["logout-all"]],
  ])(
    "ends nothing smaller and offers the same again when %s",
    async (_, signedIn, logoutAllStatus, expected) => {
      jar.set("weather_session", "secret");
      const calls = api(signedIn, logoutAllStatus);
      const response = await press(drawnFor(ANN));
      expect(calls).toEqual(expected);
      expect(response.headers.get("location")).toBe(
        `https://auth.barrels.test/signed-out?done=not-ended&account=${ANN}&try=all`
      );
      expect(response.headers.has("set-cookie")).toBe(false);
    }
  );

  it("says so when the API confirmed nothing at all", async () => {
    jar.set("weather_session", "secret");
    api(401, 200, null, 503);
    const response = await press(drawnFor(ANN));
    expect(response.headers.get("location")).toBe(
      `https://auth.barrels.test/signed-out?done=not-ended&account=${ANN}&try=all`
    );
    expect(response.headers.has("set-cookie")).toBe(false);
  });

  it("does not claim every session ended without a cookie", async () => {
    const calls = api(ANN);
    const response = await press(drawnFor(ANN));
    expect(calls).toEqual([]);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
  });

  it.each([["https://evil.barrels.test"], [null]])(
    "refuses a post from origin %s",
    async (origin) => {
      jar.set("weather_session", "secret");
      const calls = api(ANN);
      const response = await press(drawnFor(ANN), origin);
      expect(response.status).toBe(403);
      expect(calls).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
    }
  );
});
