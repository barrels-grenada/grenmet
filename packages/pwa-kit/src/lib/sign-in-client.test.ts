// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { PendingStorage } from "./sign-in-client";
import {
  buildContinueUrl,
  createChallenge,
  FINISHING_KEY,
  RedeemError,
  readCallback,
  readSignIn,
  redeemCode,
  signInFinished,
  startSignIn,
} from "./sign-in-client";

const SECRET_PARAMS = /code=|state=|error=/u;
const noScrub = () => undefined;
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

const config = {
  app: "salesbus",
  authUrl: "https://auth.barrels.gd",
  redirectUri: "https://salesbus.barrels.gd/auth/return",
};

function memoryStorage(): PendingStorage & { size: () => number } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
    size: () => map.size,
  };
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

describe("createChallenge", () => {
  it("makes an RFC 7636 verifier and its S256 challenge, fresh each time", async () => {
    const one = await createChallenge();
    const two = await createChallenge();
    expect(one.verifier).toMatch(TOKEN);
    expect(one.challenge).toMatch(TOKEN);
    expect(one.challenge).toBe(await s256(one.verifier));
    expect(one.state.length).toBeGreaterThanOrEqual(16);
    expect(two.verifier).not.toBe(one.verifier);
    expect(two.state).not.toBe(one.state);
  });
});

describe("startSignIn", () => {
  it("keeps verifier and state, and sends only the challenge to auth", async () => {
    const storage = memoryStorage();
    const navigate = vi.fn();
    await startSignIn(config, storage, navigate);
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.barrels.gd");
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("app")).toBe("salesbus");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(config.redirectUri);
    const stored = JSON.parse(
      storage.getItem("barrels:sign-in:pending") as string
    );
    expect(url.searchParams.get("state")).toBe(stored.state);
    expect(url.searchParams.get("code_challenge")).toBe(
      await s256(stored.verifier)
    );
    expect(url.toString()).not.toContain(stored.verifier);
  });
});

describe("buildContinueUrl prompt", () => {
  it("adds prompt=login only when a fresh credential is wanted", () => {
    const challenge = { challenge: "c", state: "s" };
    expect(buildContinueUrl(config, challenge)).not.toContain("prompt");
    expect(
      new URL(
        buildContinueUrl({ ...config, freshCredential: true }, challenge)
      ).searchParams.get("prompt")
    ).toBe("login");
  });
});

describe("buildContinueUrl", () => {
  it("builds the handoff address", () => {
    const url = buildContinueUrl(config, { challenge: "c", state: "s" });
    expect(url).toContain("https://auth.barrels.gd/continue?app=salesbus");
  });
});

describe("readSignIn", () => {
  const PAGE = config.redirectUri;

  async function finishing() {
    const storage = memoryStorage();
    const navigate = vi.fn();
    await startSignIn(config, storage, navigate);
    const state = new URL(navigate.mock.calls[0]?.[0]).searchParams.get(
      "state"
    );
    const back = `${PAGE}?code=one-use&state=${state}`;
    expect(readSignIn(back, storage, noScrub, true).kind).toBe("code");
    return storage;
  }

  it("says that a sign-in did not finish when the window is reloaded in between, once", async () => {
    const storage = await finishing();
    // The mark holds nothing of the code, the state or the verifier.
    expect(storage.getItem(FINISHING_KEY)).toBe("1");
    expect(readSignIn(PAGE, storage, noScrub, true)).toEqual({
      kind: "invalid",
    });
    expect(readSignIn(PAGE, storage, noScrub, true)).toEqual({ kind: "none" });
  });

  it("says nothing after the sign-in had an outcome", async () => {
    const storage = await finishing();
    signInFinished(storage);
    expect(readSignIn(PAGE, storage, noScrub, true)).toEqual({ kind: "none" });
  });
});

describe("readCallback", () => {
  it("cleans an address with an empty code, and signs nobody in or out", () => {
    const scrub = vi.fn();
    const back = `${config.redirectUri}?code=&state=x`;
    expect(readCallback(back, memoryStorage(), scrub, true)).toEqual({
      kind: "none",
    });
    expect(scrub).toHaveBeenCalledWith(config.redirectUri);
  });

  async function pending() {
    const storage = memoryStorage();
    const navigate = vi.fn();
    await startSignIn(config, storage, navigate);
    const state = new URL(
      navigate.mock.calls[0]?.[0] as string
    ).searchParams.get("state") as string;
    return { state, storage };
  }

  it("returns the code and verifier when state matches, once", async () => {
    const { state, storage } = await pending();
    const back = `${config.redirectUri}?code=one-use&state=${state}`;
    const result = readCallback(back, storage, noScrub);
    expect(result).toMatchObject({ code: "one-use", kind: "code", state });
    expect(storage.size()).toBe(0);
    expect(readCallback(back, storage, noScrub)).toEqual({ kind: "invalid" });
  });

  it("refuses a state mismatch and still ends the attempt", async () => {
    const { storage } = await pending();
    const result = readCallback(
      `${config.redirectUri}?code=one-use&state=other`,
      storage,
      noScrub
    );
    expect(result).toEqual({ kind: "invalid" });
    expect(storage.size()).toBe(0);
  });

  it("refuses a return with no state, no pending attempt, or an error", async () => {
    const { storage } = await pending();
    expect(
      readCallback(`${config.redirectUri}?code=x`, storage, noScrub)
    ).toEqual({
      kind: "invalid",
    });
    expect(
      readCallback(
        `${config.redirectUri}?code=x&state=y`,
        memoryStorage(),
        noScrub
      )
    ).toEqual({ kind: "invalid" });
    const second = await pending();
    expect(
      readCallback(
        `${config.redirectUri}?error=access_denied`,
        second.storage,
        noScrub
      )
    ).toEqual({ kind: "invalid" });
  });

  it("ignores a page load that is not a sign-in return", () => {
    expect(readCallback(config.redirectUri, memoryStorage(), noScrub)).toEqual({
      kind: "none",
    });
  });

  it("treats damaged storage as no pending attempt", () => {
    const storage = memoryStorage();
    storage.setItem("barrels:sign-in:pending", "{not json");
    expect(
      readCallback(`${config.redirectUri}?code=x&state=y`, storage, noScrub)
    ).toEqual({ kind: "invalid" });
  });
});

describe("readCallback while a session is stored on the phone", () => {
  const back = `${config.redirectUri}?code=one-use&state=abc`;
  function started() {
    const storage = memoryStorage();
    storage.setItem(
      "barrels:sign-in:pending",
      JSON.stringify({ state: "abc", verifier: "v" })
    );
    return storage;
  }

  it("gives back a return this window started, once", () => {
    const storage = started();
    expect(readCallback(back, storage, noScrub, true).kind).toBe("code");
    expect(readCallback(back, storage, noScrub, true).kind).toBe("none");
  });

  it("ignores a pasted, used or foreign return, and still cleans the address", () => {
    const seen: string[] = [];
    for (const [query, storage] of [
      ["?code=one-use&state=abc", memoryStorage()],
      ["?code=one-use&state=other", started()],
      ["?code=one-use", started()],
      ["?error=access_denied", started()],
      ["?error=access_denied&state=other", started()],
    ] as const) {
      const result = readCallback(
        `${config.redirectUri}${query}`,
        storage,
        (url) => seen.push(url),
        true
      );
      expect(result).toEqual({ kind: "none" });
      expect(storage.size()).toBe(0);
    }
    expect(new Set(seen)).toEqual(new Set([config.redirectUri]));
    expect(seen).toHaveLength(5);
  });

  it("does not hide that a sign-in this window started was refused", () => {
    const refused = `${config.redirectUri}?error=access_denied&state=abc`;
    expect(readCallback(refused, started(), noScrub, true)).toEqual({
      kind: "invalid",
    });
  });
});

describe("readCallback URL scrubbing", () => {
  const dirty = `${config.redirectUri}?code=one-use&state=abc&x=1#top`;

  it("replaces the address before returning, for a good return", () => {
    const seen: string[] = [];
    const storage = memoryStorage();
    storage.setItem(
      "barrels:sign-in:pending",
      JSON.stringify({ state: "abc", verifier: "v" })
    );
    const result = readCallback(dirty, storage, (url) => seen.push(url));
    expect(result.kind).toBe("code");
    expect(seen).toEqual([`${config.redirectUri}?x=1#top`]);
  });

  it("scrubs a forged return and an error return too", () => {
    const seen: string[] = [];
    const record = (url: string) => seen.push(url);
    expect(readCallback(dirty, memoryStorage(), record).kind).toBe("invalid");
    expect(
      readCallback(
        `${config.redirectUri}?error=access_denied&state=abc`,
        memoryStorage(),
        record
      ).kind
    ).toBe("invalid");
    expect(seen).toEqual([`${config.redirectUri}?x=1#top`, config.redirectUri]);
    for (const url of seen) {
      expect(url).not.toMatch(SECRET_PARAMS);
    }
  });

  it("does not touch the address on an ordinary page load", () => {
    const record = vi.fn();
    readCallback(`${config.redirectUri}?x=1`, memoryStorage(), record);
    expect(record).not.toHaveBeenCalled();
  });

  it("works with history.replaceState in the browser", () => {
    window.history.replaceState(null, "", "/?code=c&state=s");
    readCallback(window.location.href, memoryStorage(), (url) =>
      window.history.replaceState(null, "", url)
    );
    expect(window.location.search).toBe("");
  });
});

describe("redeemCode", () => {
  const input = {
    apiUrl: "https://api.barrels.gd/api/v1",
    code: "one-use",
    config,
    parse: (json: unknown) => json as { session_token: string },
    state: "state-value",
    verifier: "v".repeat(43),
  };

  it("posts code, verifier, state and redirect URI with no secret", async () => {
    const fetcher = vi.fn(async () => Response.json({ session_token: "t" }));
    const result = await redeemCode({ ...input, fetcher });
    expect(result).toEqual({ session_token: "t" });
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "https://api.barrels.gd/api/v1/auth/apps/salesbus/handoff/redeem"
    );
    expect(JSON.parse(init.body as string)).toEqual({
      code: "one-use",
      code_verifier: input.verifier,
      redirect_uri: config.redirectUri,
      state: "state-value",
    });
    expect(init.body as string).not.toContain("client_secret");
  });

  it("throws a RedeemError carrying only the status", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { status: 400 }));
    const error = await redeemCode({ ...input, fetcher }).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(RedeemError);
    expect((error as RedeemError).status).toBe(400);
  });
});
