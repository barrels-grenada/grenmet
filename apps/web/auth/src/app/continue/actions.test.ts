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

import { signInAgain } from "./actions";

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
    expect(returnTo).toBe(`/continue?app=salesbus&state=${STATE}`);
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
