import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { AuthApiError } from "../../types";
import {
  isLockedAnswer,
  isSessionLocked,
  loadUnlockPage,
  sessionLockResponse,
  signInOrUnlock,
} from "../session-lock";

const HOST = "https://hr.barrels.test";
const ACCOUNT = "5c0f2f44-9d1c-4d55-8f3c-3f5e5f1f0a11";
const config = {
  appName: "hr",
  authApiBaseUrl: "http://api.test",
  authApiPrefix: "/api/v1",
  authAppUrl: "https://auth.barrels.test",
  sessionCookieName: "hr_session",
};
const locked = {
  account: ACCOUNT,
  ends_in_seconds: 3600,
  locks_in_seconds: 0,
  name: "Ada",
  passkey: false,
  password: true,
  status: "locked",
};

function post(body: unknown, origin: string | null = HOST) {
  return new NextRequest(`${HOST}/auth/lock`, {
    body: JSON.stringify(body),
    headers: { host: "hr.barrels.test", ...(origin ? { origin } : {}) },
    method: "POST",
  });
}

function start(search = "") {
  return new NextRequest(`${HOST}/auth/start${search}`, {
    headers: { host: "hr.barrels.test" },
  });
}

const api = vi.spyOn(globalThis, "fetch");

beforeEach(() => {
  api.mockReset();
  jar.set("hr_session", "secret");
});
afterEach(() => jar.clear());

describe("sessionLockResponse", () => {
  it("sends the secret from the cookie, never one from the page", async () => {
    api.mockResolvedValue(Response.json(locked));
    const response = await sessionLockResponse(
      config,
      post({
        account: ACCOUNT,
        action: "unlock",
        password: "pw",
        session_token: "another",
      })
    );
    expect(await response.json()).toEqual(locked);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const [url, init] = api.mock.calls[0] ?? [];
    expect(url).toBe("http://api.test/api/v1/auth/sessions/unlock");
    expect(JSON.parse(String(init?.body))).toEqual({
      account: ACCOUNT,
      password: "pw",
      session_token: "secret",
    });
  });

  it.each([null, "https://weather.barrels.test"])(
    "refuses a page of another host (%s)",
    async (origin) => {
      const response = await sessionLockResponse(
        config,
        post({ account: ACCOUNT, action: "state" }, origin)
      );
      expect(response.status).toBe(403);
      expect(api).not.toHaveBeenCalled();
    }
  );

  it("refuses an unknown action, and a browser without a session", async () => {
    expect(
      (await sessionLockResponse(config, post({ action: "logout" }))).status
    ).toBe(400);
    jar.clear();
    expect(
      (await sessionLockResponse(config, post({ action: "state" }))).status
    ).toBe(401);
    expect(api).not.toHaveBeenCalled();
  });

  it("passes on that an older API does not know the lock (404)", async () => {
    api.mockResolvedValueOnce(
      Response.json({ detail: "Not Found" }, { status: 404 })
    );
    const state = await sessionLockResponse(config, post({ action: "state" }));
    expect(state.status).toBe(404);
  });

  it("passes a refusal on with its reason, and an outage as 503", async () => {
    api.mockResolvedValueOnce(
      Response.json({ detail: "That did not match." }, { status: 400 })
    );
    const wrong = await sessionLockResponse(
      config,
      post({ account: ACCOUNT, action: "unlock", password: "x" })
    );
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ detail: "That did not match." });
    api.mockRejectedValueOnce(new Error("down"));
    const down = await sessionLockResponse(config, post({ action: "state" }));
    expect(down.status).toBe(503);
  });
});

describe("signInOrUnlock", () => {
  it("sends a locked person to the unlock page, with the page to go on to", async () => {
    api.mockResolvedValue(Response.json(locked));
    const response = await signInOrUnlock(
      config,
      start("?returnTo=%2Fgaa%2Fleave"),
      "/unlock"
    );
    expect(response.headers.get("location")).toBe(
      `${HOST}/unlock?returnTo=%2Fgaa%2Fleave`
    );
  });

  it.each([
    ["ended", () => Response.json({ detail: "Sign in" }, { status: 401 })],
    ["open", () => Response.json({ ...locked, status: "open" })],
    [
      "nothing to unlock with",
      () => Response.json({ ...locked, password: false }),
    ],
    ["an outage", () => new Response("", { status: 502 })],
  ])("starts a full sign-in: %s", async (_case, answer) => {
    api.mockResolvedValue(answer());
    const response = await signInOrUnlock(config, start(), "/unlock");
    expect(response.headers.get("location")).toContain(
      "https://auth.barrels.test/continue?app=hr"
    );
  });

  it("asks nothing for a browser without a session", async () => {
    jar.clear();
    await signInOrUnlock(config, start(), "/unlock");
    expect(api).not.toHaveBeenCalled();
  });
});

describe("loadUnlockPage", () => {
  it("shows whose session is locked", async () => {
    api.mockResolvedValue(Response.json(locked));
    expect(await loadUnlockPage(config, "/gaa")).toEqual({
      form: {
        account: ACCOUNT,
        name: "Ada",
        passkey: false,
        password: true,
        returnTo: "/gaa",
      },
    });
  });

  it("goes on when open, and to sign-in when over", async () => {
    api.mockResolvedValueOnce(Response.json({ ...locked, status: "open" }));
    expect(await loadUnlockPage(config, "/gaa")).toEqual({
      redirectTo: "/gaa",
    });
    api.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    expect(await loadUnlockPage(config, "/gaa")).toEqual({
      redirectTo: "/auth/start?returnTo=%2Fgaa",
    });
  });
});

it("tells a locked answer from an ended one and leaves the body to read", async () => {
  const answer = (code: string, status = 401) =>
    Response.json({ code, detail: "" }, { status });
  const lockedAnswer = answer("session_locked");
  expect(await isLockedAnswer(lockedAnswer)).toBe(true);
  expect(await lockedAnswer.json()).toMatchObject({ code: "session_locked" });
  expect(await isLockedAnswer(answer("session_expired"))).toBe(false);
  expect(await isLockedAnswer(answer("session_locked", 200))).toBe(false);
  expect(await isLockedAnswer(new Response("no", { status: 401 }))).toBe(false);
});

it("tells a locked session from an ended one", () => {
  expect(isSessionLocked(new AuthApiError(401, "", [], "session_locked"))).toBe(
    true
  );
  expect(isSessionLocked(new AuthApiError(401, "", [], "session_idle"))).toBe(
    false
  );
});
