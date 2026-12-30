// @vitest-environment jsdom
// What this app adds to the shared session. The session's own rules, a second sign-in
// on a shared phone included, are tested in the kit's phone-session.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppSession,
  BUSINESS_STORAGE_KEY,
  FRESH_SIGN_IN_KEY,
  parseLogin,
  SESSION_STORAGE_KEY,
} from "@/lib/session";
import { json, loginBody, ORIGIN, routeFetch } from "@/test/product-fetch";

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const session = () =>
  new AppSession({ origin: ORIGIN, storage: window.localStorage });

describe("AppSession", () => {
  it("keeps its names on the phone: another one signs everybody out", () => {
    expect([
      SESSION_STORAGE_KEY,
      BUSINESS_STORAGE_KEY,
      FRESH_SIGN_IN_KEY,
    ]).toEqual([
      "carpark.session",
      "carpark.business",
      "carpark.fresh-sign-in",
    ]);
  });

  it("renews and signs out with the stored token", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const sent: unknown[] = [];
    routeFetch({
      [REFRESH]: async (request) => {
        sent.push(await request.json());
        return json(200, loginBody({ sessionToken: "s-2" }));
      },
      [LOGOUT]: async (request) => {
        sent.push(await request.json());
        return json(200, {});
      },
    });
    const phone = session();

    const person = await phone.whoIsSignedIn();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-2");
    expect(await phone.signOut(person?.id ?? null)).toBe("signed-out");

    expect(sent).toEqual([
      { session_token: "s-1" },
      { session_token: "s-2", this_device: true },
    ]);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("ends when the server refuses the session", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "gone");
    routeFetch({ [REFRESH]: () => json(401, { detail: "no" }) });
    const phone = session();
    await expect(phone.refresh(null)).rejects.toThrow();
    expect(phone.hasSession()).toBe(false);
  });

  it("refuses an answer that does not match the schema", async () => {
    expect(() => parseLogin({ nope: true })).toThrow();
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routeFetch({ [REFRESH]: () => json(200, { nope: true }) });
    await expect(session().refresh(null)).rejects.toThrow();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
  });
});
