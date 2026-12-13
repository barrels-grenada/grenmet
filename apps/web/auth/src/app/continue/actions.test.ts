import { afterEach, describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  })
);
const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const clearSessionCookie = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/session", () => ({
  clearSessionCookie,
  logoutSession,
  readSessionCookie,
}));
vi.mock("@/lib/handoff", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/handoff")>("@/lib/handoff");
  return { ...actual, startHandoff: vi.fn() };
});

import { continueAsAccount, signInAgain } from "./actions";

const STATE = "s".repeat(32);

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function run(values: Record<string, string>) {
  try {
    await signInAgain(form(values));
  } catch (error) {
    return (error as Error).message.replace("redirect:", "");
  }
  return null;
}

afterEach(() => vi.resetAllMocks());

describe("signInAgain (prompt=login)", () => {
  it("ends this browser's account session and returns to /continue without the prompt", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const target = await run({
      app: "salesbus",
      state: STATE,
      prompt: "login",
    });
    expect(logoutSession).toHaveBeenCalledWith("account-session");
    expect(clearSessionCookie).toHaveBeenCalled();
    const returnTo = new URL(`https://x${target}`).searchParams.get("returnTo");
    expect(returnTo).toBe(`/continue?app=salesbus&state=${STATE}&continue=1`);
  });

  it("still clears the cookie when the upstream session is already gone", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    logoutSession.mockRejectedValue(new Error("gone"));
    await run({ app: "salesbus", state: STATE, prompt: "login" });
    expect(clearSessionCookie).toHaveBeenCalled();
  });

  it("does nothing for a malformed request", async () => {
    expect(await run({ app: "salesbus", state: "short" })).toBe("/");
    expect(logoutSession).not.toHaveBeenCalled();
    expect(clearSessionCookie).not.toHaveBeenCalled();
  });
});

describe("continueAsAccount (#3755)", () => {
  const CHALLENGE = "c".repeat(43);
  const REDIRECT = "https://salesbus.barrels.gd/";

  async function confirm(values: Record<string, string>) {
    try {
      await continueAsAccount(form(values));
    } catch (error) {
      return (error as Error).message.replace("redirect:", "");
    }
    return null;
  }

  it("returns to /continue marked as confirmed, keeping the PKCE request", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const target = await confirm({
      app: "salesbus",
      state: STATE,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      redirect_uri: REDIRECT,
    });
    const url = new URL(`https://x${target}`);
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("continue")).toBe("1");
    expect(url.searchParams.get("code_challenge")).toBe(CHALLENGE);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
  });

  it("does not mark a request confirmed when there is no session", async () => {
    readSessionCookie.mockResolvedValue(null);
    const target = await confirm({ app: "salesbus", state: STATE });
    expect(target).not.toContain("continue=1");
  });

  it("drops prompt=login rather than carrying it", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const target = await confirm({ app: "salesbus", state: STATE });
    expect(target).not.toContain("prompt");
  });

  it("ignores a malformed request", async () => {
    expect(await confirm({ app: "salesbus", state: "short" })).toBe("/");
  });
});
