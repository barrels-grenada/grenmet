// @vitest-environment jsdom
import { callerFor } from "@barrelsgd/pwa-kit/lib/owner-call";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionEnded } from "@/lib/problems";
import type { EndReason, SessionStorageLike } from "@/lib/session";
import {
  BusSession,
  browserLocalStorage,
  browserSessionStorage,
  FRESH_SIGN_IN_KEY,
  OWNER_KEY,
  parseLogin,
  SESSION_STORAGE_KEY,
} from "@/lib/session";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/bus-fetch";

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
  return new BusSession({ origin: ORIGIN, storage, now: () => Date.now() });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BusSession storage", () => {
  it("keeps the session token in the injected storage and the person in memory only", () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);

    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));

    expect([...storage.map.entries()]).toEqual([
      [SESSION_STORAGE_KEY, "s-1"],
      // The opaque id only, so the app opens without signal. No name, no email.
      [OWNER_KEY, "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e"],
    ]);
    expect(session.person()).toEqual({
      id: "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e",
      email: "rider@example.test",
      fullName: "Test Person",
    });
    expect(window.localStorage.length).toBe(0);
  });

  it("reads a session token left by an earlier load of this tab", () => {
    const storage = fakeStorage();
    storage.setItem(SESSION_STORAGE_KEY, "kept");

    expect(sessionWith(storage).hasSession()).toBe(true);
    expect(sessionWith(null).hasSession()).toBe(false);
  });

  it("uses localStorage for the session and sessionStorage for the sign-in attempt", () => {
    expect(browserLocalStorage()).toBe(window.localStorage);
    expect(browserSessionStorage()).toBe(window.sessionStorage);
  });
});

describe("parseLogin", () => {
  it("refuses an answer that does not match the schema", () => {
    expect(() => parseLogin({ nope: true })).toThrow();
  });
});

describe("BusSession refresh", () => {
  it("turns a token kept from before a reload into a signed-in person", async () => {
    const storage = fakeStorage();
    storage.setItem(SESSION_STORAGE_KEY, "kept");
    const session = sessionWith(storage);
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "renewed" })),
    });

    await session.ensureFresh();

    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(session.person()?.email).toBe("rider@example.test");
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
        await session.signOut(session.person()?.id ?? null);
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

  it("lives on when a call is refused because somebody else is signed in", async () => {
    const session = sessionWith(null);
    session.adopt(parseLogin(loginBody({ sessionToken: "second" })));
    const spy = routeFetch({});
    const run = vi.fn();
    await expect(
      callerFor(session, "somebody-else", sessionEnded).call(run)
    ).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(countCalls(spy, REFRESH)).toBe(0);
    expect(session.hasSession()).toBe(true);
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
    // A server-ended session asks for a fresh sign-in next time (#3630).
    expect(storage.map.get(FRESH_SIGN_IN_KEY)).toBe("1");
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
    // Dropped sessions also force a fresh sign-in (#3630).
    expect(storage.map.get(FRESH_SIGN_IN_KEY)).toBe("1");
  });
});

describe("BusSession sign-out", () => {
  it("revokes on the server and clears the tab even when that call fails", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "bye" })));
    const spy = routeFetch({ [LOGOUT]: () => json(500, {}) });

    await session.signOut(session.person()?.id ?? null);

    expect(countCalls(spy, LOGOUT)).toBe(1);
    expect(session.hasSession()).toBe(false);
    expect(session.person()).toBeNull();
    // Only the not-a-secret flag stays: the next sign-in asks for a fresh credential.
    expect([...storage.map.keys()]).toEqual([FRESH_SIGN_IN_KEY]);
    expect(session.needsFreshCredential()).toBe(true);
  });

  it("belongs to nobody while the server is still being told", async () => {
    const session = sessionWith(fakeStorage());
    session.adopt(parseLogin(loginBody({ sessionToken: "bye" })));
    let answer: (response: Response) => void = () => undefined;
    const slow = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const spy = routeFetch({ [LOGOUT]: () => slow });

    const leaving = session.signOut(session.person()?.id ?? null);
    await vi.waitFor(() => expect(countCalls(spy, LOGOUT)).toBe(1));

    expect(session.ownerId()).toBeNull();
    expect(session.person()).toBeNull();
    answer(json(200, {}));
    expect(await leaving).toBe("signed-out");
  });

  it("clears the fresh-credential flag once a sign-in is adopted", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "one" })));
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    await session.signOut(session.person()?.id ?? null);
    expect(session.needsFreshCredential()).toBe(true);

    await session.takeOver(parseLogin(loginBody({ sessionToken: "two" })));
    expect(session.needsFreshCredential()).toBe(false);
  });

  it("does not ask for a fresh credential on a first sign-in", () => {
    expect(sessionWith(fakeStorage()).needsFreshCredential()).toBe(false);
  });
});

describe("BusSession with two instances on one phone", () => {
  it("refreshes with the token another instance stored, not its own stale copy", async () => {
    const storage = fakeStorage();
    const first = sessionWith(storage);
    first.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    // The second instance (another tab) rotated the token.
    storage.map.set(SESSION_STORAGE_KEY, "s-2");
    const sent: string[] = [];
    routeFetch({
      [REFRESH]: async (request) => {
        sent.push(
          ((await request.json()) as { session_token: string }).session_token
        );
        return json(200, loginBody({ sessionToken: "s-3" }));
      },
    });

    await first.refresh(null);

    expect(sent).toEqual(["s-2"]);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-3");
  });

  it("adopts a new token on a storage event, and ends when another instance signed out", () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const reasons: EndReason[] = [];
    session.onEnded((reason) => reasons.push(reason));
    const stop = session.watchStorage(window);

    storage.map.set(SESSION_STORAGE_KEY, "s-2");
    window.dispatchEvent(
      new StorageEvent("storage", { key: SESSION_STORAGE_KEY })
    );
    expect(session.hasSession()).toBe(true);
    expect(reasons).toEqual([]);

    storage.map.delete(SESSION_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent("storage", { key: SESSION_STORAGE_KEY })
    );
    expect(session.hasSession()).toBe(false);
    expect(reasons).toEqual(["expired"]);
    stop();
  });

  it("ignores storage events for other keys and after it stops watching", () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const stop = session.watchStorage(window);
    storage.map.delete(SESSION_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent("storage", { key: "something-else" })
    );
    expect(session.hasSession()).toBe(true);
    stop();
    window.dispatchEvent(
      new StorageEvent("storage", { key: SESSION_STORAGE_KEY })
    );
    expect(session.hasSession()).toBe(true);
  });
});

describe("BusSession after another instance signed out", () => {
  it("does not refresh a session whose stored token was removed", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    storage.map.delete(SESSION_STORAGE_KEY);
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    });

    await expect(session.refresh(null)).rejects.toThrow();

    expect(countCalls(spy, REFRESH)).toBe(0);
    expect(session.hasSession()).toBe(false);
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
  });
});

describe("BusSession with storage that refuses a write", () => {
  it("does not treat a missing stored token as another tab's sign-out after a sign-out and a refused write", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    await session.signOut(session.person()?.id ?? null);
    // The next sign-in cannot be stored (quota or a refusing browser).
    storage.setItem = () => {
      throw new Error("quota");
    };
    session.adopt(parseLogin(loginBody({ sessionToken: "s-2" })));
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-3" })),
    });

    await session.refresh(null);

    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(session.hasSession()).toBe(true);
  });
});

describe("BusSession taking over from a session already on the phone", () => {
  const SECOND_ID = "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e";

  /** Answers a refresh with `next` and lists the tokens a logout named. */
  function server(next: Parameters<typeof loginBody>[0]) {
    const ended: string[] = [];
    routeFetch({
      [LOGOUT]: async (request) => {
        const body = (await request.json()) as { session_token: string };
        ended.push(body.session_token);
        return json(200, { message: "ok" });
      },
      [REFRESH]: () => json(200, loginBody(next)),
    });
    return ended;
  }

  it("ends the stored session on the server, not a copy this window read earlier", async () => {
    const storage = fakeStorage();
    storage.setItem(SESSION_STORAGE_KEY, "s-1");
    const session = sessionWith(storage);
    // The first person's window renewed while this one was signing in.
    storage.setItem(SESSION_STORAGE_KEY, "s-2");
    const ended = server({});

    await session.takeOver(
      parseLogin(loginBody({ sessionToken: "s-9", userId: SECOND_ID }))
    );

    expect(ended).toEqual(["s-2"]);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-9");
  });

  it("ends every app on this phone for a press on Sign out", async () => {
    const session = sessionWith(fakeStorage());
    await session.takeOver(parseLogin(loginBody({ sessionToken: "s-9" })));
    const sent: unknown[] = [];
    routeFetch({
      [LOGOUT]: async (request) => {
        sent.push(await request.json());
        return json(200, {});
      },
    });
    await session.signOut(session.person()?.id ?? null);
    expect(sent).toEqual([{ session_token: "s-9", this_device: true }]);
  });

  it("ends nothing when no session was stored", async () => {
    const storage = fakeStorage();
    const ended = server({});
    await sessionWith(storage).takeOver(
      parseLogin(loginBody({ sessionToken: "s-9" }))
    );
    expect(ended).toEqual([]);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-9");
  });

  it("leaves the first window signed in when both sign-ins are the same person", async () => {
    const storage = fakeStorage();
    const first = sessionWith(storage);
    first.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const reasons: EndReason[] = [];
    first.onEnded((reason) => reasons.push(reason));
    const ended = server({ accessToken: "access-3", sessionToken: "s-10" });

    await sessionWith(storage).takeOver(
      parseLogin(loginBody({ sessionToken: "s-9" }))
    );
    await first.refresh(null);

    expect(ended).toEqual(["s-1"]);
    expect(reasons).toEqual([]);
    expect(first.authorisation()).toEqual({ Authorization: "Bearer access-3" });
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-10");
  });
});

describe("BusSession after another person signed in", () => {
  const OTHER = "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
  const theirs = (sessionToken: string) =>
    loginBody({
      accessToken: "access-other",
      email: "second@example.test",
      sessionToken,
      userId: OTHER,
    });

  /** The first person's window; the second one's sign-in is stored since. */
  function replaced() {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    const login = parseLogin(loginBody({ sessionToken: "s-1" }));
    session.adopt(login);
    storage.setItem(SESSION_STORAGE_KEY, "s-other");
    return { first: login.user.id, session, storage };
  }

  it("signs nobody out when it cannot ask who is here", async () => {
    const { first, session, storage } = replaced();
    routeFetch({ [REFRESH]: () => Promise.reject(new TypeError("offline")) });
    const sure = vi.fn();
    expect(await session.signOut(first, sure)).toBe("not-checked");
    expect(sure).not.toHaveBeenCalled();
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other");
  });

  it("asks again when another sign-in lands while a sign-out asks who is here", async () => {
    const { first, session, storage } = replaced();
    const ended: unknown[] = [];
    const answers = [
      () => {
        // No Web Locks here: another window stores its sign-in meanwhile.
        storage.setItem(SESSION_STORAGE_KEY, "s-third");
        return loginBody({ sessionToken: "s-late" });
      },
      () => theirs("s-third-2"),
    ];
    routeFetch({
      [LOGOUT]: async (request) => {
        ended.push(await request.json());
        return json(200, {});
      },
      [REFRESH]: () => json(200, answers.shift()?.()),
    });
    const sure = vi.fn();
    expect(await session.signOut(first, sure)).toBe("somebody-else");
    expect(sure).not.toHaveBeenCalled();
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-third-2");
    expect(ended).toEqual([{ session_token: "s-late" }]);
  });

  it("does not bring a session back that ended while a sign-out asks who is here", async () => {
    const { first, session, storage } = replaced();
    routeFetch({
      [LOGOUT]: () => json(200, {}),
      [REFRESH]: () => {
        storage.removeItem(SESSION_STORAGE_KEY);
        return json(200, loginBody({ sessionToken: "s-late" }));
      },
    });
    const sure = vi.fn();
    expect(await session.signOut(first, sure)).toBe("ended");
    expect(sure).not.toHaveBeenCalled();
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
  });

  it("names the new person when they take over while two calls are under way", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(
      parseLogin(loginBody({ accessToken: "access-1", sessionToken: "s-1" }))
    );
    const told: unknown[] = [];
    session.onReplaced((change) => told.push(change));
    session.onEnded((...what) => told.push(what));
    const answers = [
      loginBody({ accessToken: "access-2", sessionToken: "s-2" }),
      theirs("s-other-2"),
    ];
    routeFetch({ [REFRESH]: () => json(200, answers.shift()) });
    const run = vi.fn(async () => {
      // Two calls at once: the other one renews first. Then somebody takes over,
      // which ends both access tokens.
      if (run.mock.calls.length === 1) {
        await session.refresh("access-1");
        storage.setItem(SESSION_STORAGE_KEY, "s-other");
      }
      throw Object.assign(new Error("401"), {
        data: {},
        name: "ResponseError",
        response: new Response(null, { status: 401 }),
        status: 401,
      });
    });
    await expect(session.call(run)).rejects.toThrow();
    expect(told).toEqual([
      {
        before: expect.objectContaining({ email: "rider@example.test" }),
        beforeId: "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e",
        person: expect.objectContaining({ id: OTHER }),
      },
    ]);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other-2");
  });
});
