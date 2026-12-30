// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidResponse } from "./call-errors";
import type {
  EndReason,
  LoginAnswer,
  LogoutBody,
  SessionApi,
  SessionStorageLike,
} from "./phone-session";
import {
  browserLocalStorage,
  PhoneSession,
  sessionKeys,
} from "./phone-session";

const ORIGIN = "https://api.example.test";
const APP = "someapp";
const {
  business: BUSINESS_STORAGE_KEY,
  fresh: FRESH_SIGN_IN_KEY,
  session: SESSION_STORAGE_KEY,
} = sessionKeys(APP);

type Routes = Record<
  string,
  (request: Request) => Response | Promise<Response>
>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

/** Stubs fetch with routes keyed by "METHOD /path"; any other call answers 599. */
function routeFetch(routes: Routes) {
  const spy = vi.fn((request: Request) => {
    const key = `${request.method} ${new URL(request.url).pathname}`;
    return routes[key]?.(request) ?? new Response(null, { status: 599 });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function countCalls(spy: ReturnType<typeof routeFetch>, key: string): number {
  return spy.mock.calls.filter(
    ([request]) => `${request.method} ${new URL(request.url).pathname}` === key
  ).length;
}

function loginBody(given: {
  readonly accessExpiresInMs?: number;
  readonly accessToken?: string;
  readonly email?: string;
  readonly sessionToken?: string;
  readonly userId?: string;
}): LoginAnswer {
  const expires = Date.now() + (given.accessExpiresInMs ?? 900_000);
  return {
    access_token: given.accessToken ?? "access-token-one",
    access_token_expires_at: new Date(expires).toISOString(),
    session_token: given.sessionToken ?? "s-default",
    user: {
      email: given.email ?? "organiser@example.test",
      id: given.userId ?? "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e",
    },
  };
}

function parseLogin(data: unknown): LoginAnswer {
  if (typeof data !== "object" || data === null || !("session_token" in data)) {
    throw invalidResponse();
  }
  return data as LoginAnswer;
}

/** An API client as an app would pass one: throws the generated client's error. */
async function post(path: string, body: LogoutBody, signal: AbortSignal) {
  const response = await fetch(
    new Request(`${ORIGIN}/api/v1/auth/sessions/${path}`, {
      body: JSON.stringify(body),
      method: "POST",
      signal,
    })
  );
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(String(response.status)), {
      data,
      name: "ResponseError",
      response,
      status: response.status,
    });
  }
  return data;
}

const api: SessionApi = {
  connect: () => undefined,
  logout: (body, signal) => post("logout", body, signal),
  refresh: async (token, signal) =>
    parseLogin(await post("refresh", { session_token: token }, signal)),
};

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
  return new PhoneSession({ api, app: APP, storage });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PhoneSession storage", () => {
  it("keeps the session token in the injected storage (localStorage in the browser)", () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);

    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    session.chooseBusiness("biz-1");

    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-1");
    expect(storage.map.get(BUSINESS_STORAGE_KEY)).toBe("biz-1");
    expect(session.personEmail()).toBe("organiser@example.test");
    expect(window.sessionStorage.length).toBe(0);
  });

  it("reads a session token left by an earlier load of this tab", () => {
    const storage = fakeStorage();
    storage.setItem(SESSION_STORAGE_KEY, "kept");

    expect(sessionWith(storage).hasSession()).toBe(true);
    expect(sessionWith(null).hasSession()).toBe(false);
  });

  it("uses the browser's localStorage, so the session outlives the tab (ADR-0086)", () => {
    expect(browserLocalStorage()).toBe(window.localStorage);
  });
});

describe("PhoneSession names", () => {
  it("keeps two apps on one phone apart", async () => {
    const storage = fakeStorage();
    const names: string[] = [];
    vi.stubGlobal("navigator", {
      locks: {
        request: (name: string, task: () => Promise<unknown>) => {
          names.push(name);
          return task();
        },
      },
    });
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    const one = new PhoneSession({ api, app: "one", storage });
    const two = new PhoneSession({ api, app: "two", storage });
    one.adopt(loginBody({ sessionToken: "s-one" }));
    two.adopt(loginBody({ sessionToken: "s-two" }));

    await one.signOut(one.person()?.id ?? null);

    // Renamed keys would sign everybody out, so the names are written out here.
    expect(Object.fromEntries(storage.map)).toEqual({
      "one.fresh-sign-in": "1",
      "two.session": "s-two",
    });
    expect(names).toEqual(["one.session.refresh"]);
  });

  it("gives the client the access token of the moment, and none after sign-out", async () => {
    let headers: () => Record<string, string> = () => ({});
    const connect = (given: typeof headers) => {
      headers = given;
    };
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    const session = new PhoneSession({
      api: { ...api, connect },
      app: APP,
      storage: fakeStorage(),
    });
    session.adopt(loginBody({ accessToken: "access-1" }));
    session.prepare();
    expect(headers()).toEqual({ Authorization: "Bearer access-1" });
    await session.signOut(session.person()?.id ?? null);
    expect(headers()).toEqual({});
  });
});

describe("PhoneSession refresh", () => {
  it("replaces the stored token and shares one request between callers", async () => {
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

  it("returns to sign-in when the server refuses the session", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "gone" })));
    routeFetch({ [REFRESH]: () => json(401, { detail: "no" }) });
    const reasons: EndReason[] = [];
    session.onEnded((reason) => reasons.push(reason));

    await expect(session.refresh(null)).rejects.toThrow();

    expect(session.hasSession()).toBe(false);
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
    expect(session.needsFreshCredential()).toBe(true);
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

describe("PhoneSession sign-out", () => {
  it("revokes on the server and clears the tab even when that call fails", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "bye" })));
    session.chooseBusiness("biz-1");
    routeFetch({ [LOGOUT]: () => json(500, {}) });

    await session.signOut(session.person()?.id ?? null);

    expect(session.hasSession()).toBe(false);
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
    expect(storage.map.has(BUSINESS_STORAGE_KEY)).toBe(false);
    // Only the not-a-secret flag stays: the next sign-in asks for a fresh credential.
    expect([...storage.map.keys()]).toEqual([FRESH_SIGN_IN_KEY]);
    expect(session.needsFreshCredential()).toBe(true);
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

describe("PhoneSession with two instances on one phone", () => {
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

describe("PhoneSession after another instance signed out", () => {
  it("does not refresh a session whose stored token was removed", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const reasons: EndReason[] = [];
    session.onEnded((reason) => reasons.push(reason));
    storage.map.delete(SESSION_STORAGE_KEY);
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    });

    await expect(session.refresh(null)).rejects.toThrow();

    expect(countCalls(spy, REFRESH)).toBe(0);
    expect(session.hasSession()).toBe(false);
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
    expect(session.needsFreshCredential()).toBe(true);
    expect(reasons).toEqual(["expired"]);
  });

  it("does not refresh a session restored on load once its token is removed", async () => {
    const storage = fakeStorage();
    storage.map.set(SESSION_STORAGE_KEY, "s-1");
    const session = sessionWith(storage);
    storage.map.delete(SESSION_STORAGE_KEY);
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    });

    await expect(session.refresh(null)).rejects.toThrow();

    expect(countCalls(spy, REFRESH)).toBe(0);
    expect(session.hasSession()).toBe(false);
  });

  it("still refreshes from memory where storage is blocked", async () => {
    const session = sessionWith(null);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    });

    await session.refresh(null);

    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(session.hasSession()).toBe(true);
  });

  it("still refreshes from memory after a sign-out when the next sign-in cannot be stored", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    await session.signOut(session.person()?.id ?? null);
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

describe("PhoneSession sign-out racing a refresh in another instance (#3780)", () => {
  function gate() {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  }

  it("revokes the new token and ends instead of reviving a signed-out session", async () => {
    const storage = fakeStorage();
    const first = sessionWith(storage);
    first.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const second = sessionWith(storage);
    const reasons: EndReason[] = [];
    first.onEnded((reason) => reasons.push(reason));
    const refreshing = gate();
    const revoked: string[] = [];
    routeFetch({
      [REFRESH]: async () => {
        await refreshing.opened;
        return json(200, loginBody({ sessionToken: "s-2" }));
      },
      [LOGOUT]: async (request) => {
        revoked.push(
          ((await request.json()) as { session_token: string }).session_token
        );
        return json(200, {});
      },
    });

    const refresh = first.refresh(null);
    await second.signOut(second.person()?.id ?? null);
    refreshing.open();
    await expect(refresh).rejects.toThrow();
    await vi.waitFor(() => expect(revoked).toContain("s-2"));

    expect(first.hasSession()).toBe(false);
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
    expect(reasons).toHaveLength(1);
  });

  it("waits for the refresh lock and revokes the token the refresh stored", async () => {
    const storage = fakeStorage();
    const first = sessionWith(storage);
    first.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const second = sessionWith(storage);
    // A one-lock stand-in for navigator.locks.
    let tail: Promise<unknown> = Promise.resolve();
    vi.stubGlobal("navigator", {
      locks: {
        request: (_name: string, task: () => Promise<unknown>) => {
          const run = tail.then(task);
          tail = run.catch(() => undefined);
          return run;
        },
      },
    });
    const refreshing = gate();
    const revoked: string[] = [];
    routeFetch({
      [REFRESH]: async () => {
        await refreshing.opened;
        return json(200, loginBody({ sessionToken: "s-2" }));
      },
      [LOGOUT]: async (request) => {
        revoked.push(
          ((await request.json()) as { session_token: string }).session_token
        );
        return json(200, {});
      },
    });

    const refresh = first.refresh(null);
    const signedOut = second.signOut(first.person()?.id ?? null);
    refreshing.open();
    await Promise.all([refresh, signedOut]);

    expect(revoked).toEqual(["s-2"]);
    expect(second.hasSession()).toBe(false);
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
  });

  it("revokes the new token when the refresh answers while the sign-out is still waiting on its logout", async () => {
    const storage = fakeStorage();
    const first = sessionWith(storage);
    first.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    const second = sessionWith(storage);
    const refreshing = gate();
    const loggingOut = gate();
    const revoked: string[] = [];
    routeFetch({
      [REFRESH]: async () => {
        await refreshing.opened;
        return json(200, loginBody({ sessionToken: "s-2" }));
      },
      [LOGOUT]: async (request) => {
        revoked.push(
          ((await request.json()) as { session_token: string }).session_token
        );
        await loggingOut.opened;
        return json(200, {});
      },
    });

    const refresh = first.refresh(null);
    const signedOut = second.signOut(second.person()?.id ?? null);
    refreshing.open();
    await expect(refresh).rejects.toThrow();
    loggingOut.open();
    await signedOut;

    await vi.waitFor(() => expect(revoked).toEqual(["s-1", "s-2"]));
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
  });
});

describe("PhoneSession taking over from a session already on the phone", () => {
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

describe("PhoneSession after another person signed in", () => {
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
    const told: unknown[] = [];
    session.onEnded((...what) => told.push(what));
    return { first: login.user.id, session, storage, told };
  }

  it("signs nobody out for a button of the first person, and says who is here", async () => {
    const { first, session, storage, told } = replaced();
    const spy = routeFetch({
      [REFRESH]: () => json(200, theirs("s-other-2")),
      [LOGOUT]: () => json(200, {}),
    });
    const sure = vi.fn();
    expect(await session.signOut(first, sure)).toBe("somebody-else");
    expect(sure).not.toHaveBeenCalled();
    expect(countCalls(spy, LOGOUT)).toBe(0);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other-2");
    expect(told).toEqual([["replaced", "second@example.test"]]);
  });

  it("signs nobody out when an unknown person turns out to be replaced", async () => {
    const { session, storage } = replaced();
    const spy = routeFetch({
      [REFRESH]: () => json(200, theirs("s-other-2")),
      [LOGOUT]: () => json(200, {}),
    });
    const sure = vi.fn();
    expect(await session.signOut(null, sure)).toBe("ended");
    expect(sure).not.toHaveBeenCalled();
    expect(countCalls(spy, LOGOUT)).toBe(0);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other-2");
  });

  it("signs nobody out when it cannot ask who is here", async () => {
    const { first, session, storage } = replaced();
    routeFetch({ [REFRESH]: () => Promise.reject(new TypeError("offline")) });
    const sure = vi.fn();
    expect(await session.signOut(first, sure)).toBe("not-checked");
    expect(sure).not.toHaveBeenCalled();
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other");
  });

  it("runs nothing more in that window, whatever is stored, until a new sign-in", async () => {
    const { session, storage } = replaced();
    routeFetch({ [REFRESH]: () => json(200, theirs("s-other-2")) });
    await expect(session.refresh(null)).rejects.toThrow();
    const run = vi.fn(() => Promise.resolve("ran"));
    storage.setItem(SESSION_STORAGE_KEY, "s-other-3");
    await expect(session.call(run)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other-3");
    await session.takeOver(parseLogin(loginBody({ sessionToken: "s-new" })));
    await expect(session.call(run)).resolves.toBe("ran");
  });

  it("does not run a call that waited for its renewal while somebody took over", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(
      parseLogin(loginBody({ accessExpiresInMs: 1000, sessionToken: "s-1" }))
    );
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    routeFetch({
      [LOGOUT]: () => json(200, {}),
      [REFRESH]: async () => {
        await opened;
        return json(200, loginBody({ sessionToken: "s-2" }));
      },
    });
    const run = vi.fn(() => Promise.resolve("ran"));
    const call = session.call(run);
    await session.takeOver(parseLogin(theirs("s-other")));
    open();
    await expect(call).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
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
    expect(told).toEqual([["replaced", "second@example.test"]]);
    expect(storage.map.get(SESSION_STORAGE_KEY)).toBe("s-other-2");
  });
});
