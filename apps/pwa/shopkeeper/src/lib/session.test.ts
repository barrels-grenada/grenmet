// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EndReason, SessionStorageLike } from "@/lib/session";
import {
  BUSINESS_STORAGE_KEY,
  browserLocalStorage,
  browserSessionStorage,
  FRESH_SIGN_IN_KEY,
  parseLogin,
  SESSION_STORAGE_KEY,
  ShopSession,
} from "@/lib/session";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/shop-fetch";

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
  return new ShopSession({ origin: ORIGIN, storage, now: () => Date.now() });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ShopSession storage", () => {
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

describe("ShopSession person and tab storage", () => {
  it("knows the signed-in person's id after a sign-in and forgets it on sign-out", async () => {
    const session = sessionWith(fakeStorage());
    expect(session.userId()).toBeNull();
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    expect(session.userId()).not.toBeNull();
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    await session.signOut();
    expect(session.userId()).toBeNull();
  });

  it("keeps the sign-in attempt in this tab's sessionStorage", () => {
    expect(browserSessionStorage()).toBe(window.sessionStorage);
  });

  it("sweeps the leaving person's stored sales on sign-out and leaves other keys", async () => {
    const storage = window.localStorage;
    storage.clear();
    const login = parseLogin(loginBody({ sessionToken: "s-1" }));
    storage.setItem(`shopkeeper.sale.${login.user.id}.b-1`, "{}");
    storage.setItem(`shopkeeper.void.${login.user.id}.b-1.s-1`, "{}");
    // Somebody whose session another sign-in replaced can still settle theirs.
    storage.setItem("shopkeeper.sale.u-2.b-9", "{}");
    storage.setItem("pwa-kit.install.shopkeeper", "{}");
    const session = sessionWith(storage);
    session.adopt(login);
    routeFetch({ [LOGOUT]: () => json(200, {}) });
    await session.signOut();
    expect(storage.getItem(`shopkeeper.sale.${login.user.id}.b-1`)).toBeNull();
    expect(
      storage.getItem(`shopkeeper.void.${login.user.id}.b-1.s-1`)
    ).toBeNull();
    expect(storage.getItem("shopkeeper.sale.u-2.b-9")).toBe("{}");
    expect(storage.getItem("pwa-kit.install.shopkeeper")).toBe("{}");
    storage.clear();
  });

  it("sweeps stored sales on sign-out even when the revoke call fails", async () => {
    const storage = window.localStorage;
    storage.clear();
    const login = parseLogin(loginBody({ sessionToken: "s-1" }));
    storage.setItem(`shopkeeper.sale.${login.user.id}.b-1`, "{}");
    const session = sessionWith(storage);
    session.adopt(login);
    routeFetch({ [LOGOUT]: () => json(500, { detail: "down" }) });
    await session.signOut();
    expect(storage.getItem(`shopkeeper.sale.${login.user.id}.b-1`)).toBeNull();
    storage.clear();
  });
});

describe("parseLogin", () => {
  it("refuses an answer that does not match the schema", () => {
    expect(() => parseLogin({ nope: true })).toThrow();
  });
});

describe("ShopSession refresh", () => {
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

describe("ShopSession sign-out", () => {
  it("revokes on the server and clears the tab even when that call fails", async () => {
    const storage = fakeStorage();
    const session = sessionWith(storage);
    session.adopt(parseLogin(loginBody({ sessionToken: "bye" })));
    session.chooseBusiness("biz-1");
    routeFetch({ [LOGOUT]: () => json(500, {}) });

    await session.signOut();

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
    await session.signOut();
    expect(session.needsFreshCredential()).toBe(true);

    session.adopt(parseLogin(loginBody({ sessionToken: "two" })));
    expect(session.needsFreshCredential()).toBe(false);
  });

  it("does not ask for a fresh credential on a first sign-in", () => {
    expect(sessionWith(fakeStorage()).needsFreshCredential()).toBe(false);
  });
});

describe("ShopSession with two instances on one phone", () => {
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

describe("ShopSession after another instance signed out", () => {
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

describe("ShopSession with storage blocked", () => {
  it("keeps refreshing from memory when the browser gives it no storage", async () => {
    const session = sessionWith(null);
    session.adopt(parseLogin(loginBody({ sessionToken: "s-1" })));
    routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
    });

    await session.refresh(null);

    expect(session.hasSession()).toBe(true);
  });
});

describe("ShopSession sign-out racing a refresh in another instance (#3780)", () => {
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
    await second.signOut();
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
    const signedOut = second.signOut();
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
    const signedOut = second.signOut();
    refreshing.open();
    await expect(refresh).rejects.toThrow();
    loggingOut.open();
    await signedOut;

    await vi.waitFor(() => expect(revoked).toEqual(["s-1", "s-2"]));
    expect(storage.map.has(SESSION_STORAGE_KEY)).toBe(false);
  });
});

describe("ShopSession taking over from a session already on the phone", () => {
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
