// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserSessionStorage,
  type EndReason,
  JanitorSession,
  parseLogin,
  SESSION_STORAGE_KEY,
  type SessionStorageLike,
} from "@/lib/session";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";

/** A Map-backed sessionStorage stand-in. */
function fakeStorage(): SessionStorageLike & {
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function sessionWith(storage: SessionStorageLike | null) {
  return new JanitorSession({ origin: ORIGIN, storage, now: () => Date.now() });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("JanitorSession storage", () => {
  it("keeps the session token in sessionStorage and the person in memory only", () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);

    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));

    expect([...storage.map.entries()]).toEqual([[SESSION_STORAGE_KEY, "s-1"]]);
    expect(session.person()).toEqual({
      id: "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e",
      email: "cleaner@example.test",
      fullName: "Test Cleaner",
    });
    expect(window.localStorage.length).toBe(0);
  });

  it("reads a session token left by an earlier load of this tab", () => {
    const storage = fakeStorage();
    storage.setItem(SESSION_STORAGE_KEY, "kept");

    expect(sessionWith(storage).hasSession()).toBe(true);
    expect(sessionWith(null).hasSession()).toBe(false);
  });

  it("uses this tab's sessionStorage in the browser", () => {
    expect(browserSessionStorage()).toBe(window.sessionStorage);
  });
});

describe("parseLogin", () => {
  it("refuses an answer that does not match the schema", () => {
    expect(() => parseLogin({ nope: true })).toThrow();
  });
});

describe("JanitorSession refresh", () => {
  it("turns a token kept from before a reload into a signed-in person", async () => {
    const storage = fakeStorage();
    storage.setItem(SESSION_STORAGE_KEY, "kept");
    const session = sessionWith(storage);
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "renewed" })),
    });

    await session.ensureFresh();

    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(session.person()?.email).toBe("cleaner@example.test");
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("renewed");
    // A fresh access token is not renewed again.
    await session.ensureFresh();
    expect(countCalls(spy, REFRESH)).toBe(1);
  });

  it("shares one request between callers", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(
      parseLogin(loginBody({ sessionToken: "old", accessExpiresInMs: 1000 }))
    );
    const spy = routeFetch({
      [REFRESH]: () =>
        json(200, loginBody({ sessionToken: "new", accessToken: "access-2" })),
    });

    await Promise.all([session.refresh(null), session.refresh(null)]);

    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("new");
  });

  it("does not retry a call for a cleaner who signed in after it started", async () => {
    const session = sessionWith(null);
    session.adopt(parseLogin(loginBody({ sessionToken: "first" })));
    const spy = routeFetch({
      [LOGOUT]: () => json(204, null),
    });
    const refused = Object.assign(new Error("refused"), {
      name: "ResponseError",
      status: 401,
      response: new Response(null, { status: 401 }),
    });
    let runs = 0;
    const reasons: EndReason[] = [];
    session.onEnded((reason) => reasons.push(reason));

    await expect(
      session.call(async () => {
        runs += 1;
        // While the first request is pending, one cleaner leaves and another arrives.
        await session.signOut();
        session.adopt(
          parseLogin(
            loginBody({ sessionToken: "second", accessToken: "access-second" })
          )
        );
        throw refused;
      })
    ).rejects.toThrow();

    expect(runs).toBe(1);
    expect(countCalls(spy, REFRESH)).toBe(0);
    expect(session.hasSession()).toBe(true);
    expect(reasons).toEqual([]);
  });

  it("returns to sign-in when the server refuses the session", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "gone" })));
    routeFetch({ [REFRESH]: () => json(401, { detail: "no" }) });
    const reasons: EndReason[] = [];
    session.onEnded((reason) => reasons.push(reason));

    await expect(session.refresh(null)).rejects.toThrow();

    expect(session.hasSession()).toBe(false);
    expect(session.person()).toBeNull();
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
    expect(reasons).toEqual(["expired"]);
  });

  it("keeps the session when there is no signal, then ends it as dropped", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "maybe" })));
    const reasons: EndReason[] = [];
    session.onEnded((reason) => reasons.push(reason));
    routeFetch({ [REFRESH]: () => Promise.reject(new TypeError("offline")) });

    await expect(session.refresh(null)).rejects.toThrow();
    expect(session.hasSession()).toBe(true);

    routeFetch({ [REFRESH]: () => json(401, {}) });
    await expect(session.refresh(null)).rejects.toThrow();
    expect(reasons).toEqual(["dropped"]);
  });
});

describe("JanitorSession sign-out", () => {
  it("revokes on the server and clears the tab even when that call fails", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "bye" })));
    const spy = routeFetch({ [LOGOUT]: () => json(500, {}) });

    await session.signOut();

    expect(countCalls(spy, LOGOUT)).toBe(1);
    expect(session.hasSession()).toBe(false);
    expect(session.person()).toBeNull();
    expect(storage.map.size).toBe(0);
  });
});
