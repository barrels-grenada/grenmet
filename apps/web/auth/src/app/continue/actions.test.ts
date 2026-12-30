import { afterEach, describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  })
);
const readSessionCookie = vi.hoisted(() => vi.fn());
const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
const clearForNextPerson = vi.hoisted(() => vi.fn());
const releaseSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const clearSessionCookie = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({
  clearForNextPerson,
  clearSessionCookie,
  exchangeSessionForAccessToken,
  readSessionCookie,
  releaseSession,
}));
vi.mock("@/lib/handoff", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/handoff")>("@/lib/handoff");
  return { ...actual, startHandoff: vi.fn() };
});

import { startHandoff } from "@/lib/handoff";
import { continueAsAccount, joinApp, signInAgain } from "./actions";

const STATE = "s".repeat(32);

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function run(values: Record<string, string>) {
  exchangeSessionForAccessToken.mockResolvedValue({
    user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
  });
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
      account: "ann",
    });
    // The same person: the everyday apps they have open here stay.
    expect(releaseSession).toHaveBeenCalledWith("account-session");
    expect(clearForNextPerson).not.toHaveBeenCalled();
    // The ended session stays named, so that another person's sign-in ends its apps.
    expect(clearSessionCookie).not.toHaveBeenCalled();
    const returnTo = new URL(`https://x${target}`).searchParams.get("returnTo");
    expect(returnTo).toBe(`/continue?app=salesbus&state=${STATE}`);
  });

  it("still asks for a fresh credential when the session could not be ended", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    releaseSession.mockRejectedValue(new Error("gone"));
    await run({
      app: "salesbus",
      state: STATE,
      prompt: "login",
      account: "ann",
    });
    expect(clearSessionCookie).toHaveBeenCalled();
  });

  it("'Use another account' signs the browser out first, and stops when it can't", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const asked = { app: "salesbus", state: STATE, account: "ann" };
    clearForNextPerson.mockResolvedValue(true);
    expect(await run(asked)).toContain("/?app=salesbus");
    clearForNextPerson.mockResolvedValue(false);
    expect(await run(asked)).toBe("/signed-out?done=not-ended");
    expect(releaseSession).not.toHaveBeenCalled();
  });

  it.each(["ben", ""])(
    "ends nothing on a screen drawn for another account (%j) and shows it again",
    async (account) => {
      readSessionCookie.mockResolvedValue("account-session");
      const asked = { app: "salesbus", state: STATE };
      expect(await run({ ...asked, prompt: "login", account })).toBe(
        `/continue?app=salesbus&state=${STATE}&prompt=login`
      );
      // "Use another account" asks again, for the one signed in now.
      expect(await run({ ...asked, account })).toBe(
        `/continue?app=salesbus&state=${STATE}`
      );
      expect(releaseSession).not.toHaveBeenCalled();
      expect(clearForNextPerson).not.toHaveBeenCalled();
      expect(clearSessionCookie).not.toHaveBeenCalled();
    }
  );

  it("does nothing for a malformed request", async () => {
    expect(await run({ app: "salesbus", state: "short" })).toBe("/");
    expect(releaseSession).not.toHaveBeenCalled();
    expect(clearSessionCookie).not.toHaveBeenCalled();
  });
});

describe("continueAsAccount (#3755)", () => {
  const CHALLENGE = "c".repeat(43);
  const REDIRECT = "https://salesbus.barrels.gd/";

  function signedInAs(id: string) {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { email: `${id}@example.com`, full_name: id, id },
    });
  }

  async function confirm(values: Record<string, string>) {
    try {
      await continueAsAccount(form(values));
    } catch (error) {
      return (error as Error).message.replace("redirect:", "");
    }
    return null;
  }

  it("returns to /continue with the confirmed account, keeping the PKCE request", async () => {
    signedInAs("ann");
    const target = await confirm({
      account: "ann",
      app: "salesbus",
      state: STATE,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      redirect_uri: REDIRECT,
    });
    const url = new URL(`https://x${target}`);
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("account")).toBe("ann");
    expect(url.searchParams.get("code_challenge")).toBe(CHALLENGE);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
  });

  it("asks again when another account signed in after the question was shown", async () => {
    signedInAs("ben");
    const target = await confirm({
      account: "ann",
      app: "salesbus",
      state: STATE,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      redirect_uri: REDIRECT,
    });
    const url = new URL(`https://x${target}`);
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.has("account")).toBe(false);
    expect(url.searchParams.get("code_challenge")).toBe(CHALLENGE);
  });

  it("asks again when the account can't be read", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue(new Error("down"));
    const target = await confirm({
      account: "ann",
      app: "salesbus",
      state: STATE,
    });
    expect(target).not.toContain("account=");
  });

  it("does not mark a request confirmed when there is no session", async () => {
    readSessionCookie.mockResolvedValue(null);
    const target = await confirm({ app: "salesbus", state: STATE });
    expect(target).not.toContain("account=");
  });

  it("drops prompt=login rather than carrying it", async () => {
    signedInAs("ann");
    const target = await confirm({
      account: "ann",
      app: "salesbus",
      state: STATE,
    });
    expect(target).not.toContain("prompt");
  });

  it("ignores a malformed request", async () => {
    expect(await confirm({ app: "salesbus", state: "short" })).toBe("/");
  });
});

describe("joinApp", () => {
  const request = { app: "gaa-admin", state: STATE };
  const back = `/continue?app=gaa-admin&state=${STATE}`;

  async function join(account: string) {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
    });
    vi.mocked(startHandoff).mockResolvedValue({
      kind: "pending",
      label: "GMS Admin",
    });
    await expect(joinApp(form({ ...request, account }))).rejects.toThrow(
      "redirect:"
    );
    return redirect.mock.calls[0]?.[0];
  }

  it("sends the request for the account the screen was drawn for, and goes on for it only", async () => {
    expect(await join("ann")).toBe(`${back}&account=ann`);
    expect(startHandoff).toHaveBeenCalledWith(request, "account-session", true);
  });

  it.each(["ben", ""])("sends nothing for another account (%j)", async (id) => {
    expect(await join(id)).toBe(`/?ask=1&returnTo=${encodeURIComponent(back)}`);
    expect(startHandoff).not.toHaveBeenCalled();
  });
});
