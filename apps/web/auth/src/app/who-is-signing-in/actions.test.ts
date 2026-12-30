import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The real actions and address helpers run here; only the session, the API and
 * Next.js are stand-ins.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
const session = vi.hoisted(() => ({
  clearForNextPerson: vi.fn(),
  clearSessionCookie: vi.fn(),
  createSession: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
  readSessionCookie: vi.fn(),
  writeSessionCookie: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  ...session,
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
}));
const authApiFetch = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/reset-return", () => ({}));
const startCodeBrowser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/code-link-cookies", () => ({
  clearCodeBrowser: vi.fn(),
  startCodeBrowser,
}));
vi.mock("@/lib/terms-versions", () => ({
  currentTermsVersions: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/passkey-offer", () => ({
  passkeyUpgradeDestination: vi.fn().mockResolvedValue(null),
}));
const setCeremonyToken = vi.hoisted(() => vi.fn());
const takeCeremonyToken = vi.hoisted(() => vi.fn());
vi.mock("@/lib/passkey-cookies", () => ({
  PASSKEY_SIGN_IN_COOKIE: "__Host-passkey_sign_in",
  setCeremonyToken,
  takeCeremonyToken,
}));
const passkey = vi.hoisted(() => ({
  passkeySignInOptions: vi.fn(),
  passkeySignInVerify: vi.fn(),
}));
vi.mock("@/lib/passkey-api", () => passkey);

import { signInAction } from "@/app/actions";
import { initialEmailCodeState, initialSignInState } from "@/app/actions-types";
import { emailCodeAction } from "@/app/code/actions";
import {
  beginPasskeySignIn,
  finishPasskeySignIn,
} from "@/app/passkeys/actions";
import type { PasskeyAssertion } from "@/lib/passkey-types";
import { continueAsSignedIn, signInAsAnotherPerson } from "./actions";

const STATE = "s".repeat(32);
const STAFF_APP = `/continue?app=gmsdash&state=${STATE}`;
const PHONE_APP = `/continue?${new URLSearchParams({
  app: "salesbus",
  state: STATE,
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
  redirect_uri: "https://salesbus.barrels.gd/",
})}`;
const RETURNS = [STAFF_APP, PHONE_APP];
const NEW_SESSION = {
  session_expires_at: "2030-01-01T00:00:00Z",
  session_token: "bens-session",
  user: { email: "ben@example.com", full_name: "Ben", id: "ben" },
};
const CREDENTIAL = { id: "ben" } as unknown as PasskeyAssertion;

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

/** The address an action went to, or null when it stayed on the page. */
async function destination(action: Promise<unknown>): Promise<URL | null> {
  try {
    await action;
  } catch (error) {
    const { message } = error as Error;
    if (!message.startsWith("redirect:")) throw error;
    return new URL(message.slice("redirect:".length), "https://auth.test");
  }
  return null;
}

function expectQuestion(url: URL | null, returnTo: string) {
  expect(url?.pathname).toBe("/");
  expect(url?.searchParams.get("ask")).toBe("1");
  expect(url?.searchParams.get("returnTo")).toBe(returnTo);
}

function expectSignInPage(
  url: URL | null,
  returnTo: string,
  account: string | null = null
) {
  expect(url?.searchParams.get("account")).toBe(account);
  expect(url?.pathname).toBe("/");
  expect(url?.searchParams.has("ask")).toBe(false);
  expect(url?.searchParams.get("returnTo")).toBe(returnTo);
}

function signedInAs(id: "ann" | "ben") {
  session.readSessionCookie.mockResolvedValue(`${id}s-session`);
  session.exchangeSessionForAccessToken.mockResolvedValue({
    access_token: "token",
    user: { email: `${id}@example.com`, full_name: id, id },
  });
}

function askForCode(email: string, returnTo: string, ask = true) {
  return emailCodeAction(
    initialEmailCodeState,
    form({ email, returnTo, ...(ask ? { ask_when_signed_in: "1" } : {}) })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  session.readSessionCookie.mockResolvedValue(null);
  session.clearForNextPerson.mockResolvedValue(true);
  authApiFetch.mockResolvedValue({ message: "sent" });
  startCodeBrowser.mockResolvedValue("nonce");
  passkey.passkeySignInOptions.mockResolvedValue({
    ceremony_token: "token",
    options: {},
  });
});

describe.each(RETURNS)("on the way to %s", (returnTo) => {
  it("another person's address gets the question, and no code is sent", async () => {
    signedInAs("ann");
    expectQuestion(
      await destination(askForCode("ben@example.com", returnTo)),
      returnTo
    );
    expect(authApiFetch).not.toHaveBeenCalled();
    expect(startCodeBrowser).not.toHaveBeenCalled();
  });

  it("the same person goes on without a question, whatever the letter case", async () => {
    signedInAs("ann");
    expectSignInPage(
      await destination(askForCode(" ANN@example.com ", returnTo)),
      returnTo,
      "ann"
    );
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("nobody signed in: the code is sent, then signs in and returns to the app", async () => {
    expect(
      await destination(askForCode("ben@example.com", returnTo))
    ).toBeNull();
    expect(authApiFetch).toHaveBeenCalledTimes(1);

    authApiFetch.mockResolvedValue(NEW_SESSION);
    const url = await destination(
      emailCodeAction(
        initialEmailCodeState,
        form({
          ask_when_signed_in: "1",
          code: "123456",
          email: "ben@example.com",
          returnTo,
        })
      )
    );
    // Signing in is the confirmation, for this account only.
    expect(`${url?.pathname}${url?.search}`).toBe(`${returnTo}&account=ben`);
  });

  it("a password for another address gets the question before it is tried", async () => {
    signedInAs("ann");
    const values = form({
      ask_when_signed_in: "1",
      email: "ben@example.com",
      password: "secret",
      returnTo,
    });
    expectQuestion(
      await destination(signInAction(initialSignInState, values)),
      returnTo
    );
    expect(session.createSession).not.toHaveBeenCalled();
  });

  it("a passkey gets the question before it starts", async () => {
    signedInAs("ann");
    expectQuestion(
      await destination(
        beginPasskeySignIn({ askWhenSignedIn: true, returnTo })
      ),
      returnTo
    );
    expect(setCeremonyToken).not.toHaveBeenCalled();
  });

  it("a session opened meanwhile gets the question before a code or passkey is used", async () => {
    signedInAs("ann");
    const withCode = form({
      ask_when_signed_in: "1",
      code: "123456",
      email: "ben@example.com",
      returnTo,
    });
    expectQuestion(
      await destination(emailCodeAction(initialEmailCodeState, withCode)),
      returnTo
    );
    expect(authApiFetch).not.toHaveBeenCalled();
    expectQuestion(
      await destination(
        finishPasskeySignIn(CREDENTIAL, { askWhenSignedIn: true, returnTo })
      ),
      returnTo
    );
    expect(takeCeremonyToken).not.toHaveBeenCalled();
    expect(session.writeSessionCookie).not.toHaveBeenCalled();
  });

  it("a page that keeps its form uses the code and the passkey on a live session", async () => {
    signedInAs("ann");
    authApiFetch.mockResolvedValue(NEW_SESSION);
    await destination(
      emailCodeAction(
        initialEmailCodeState,
        form({ code: "123456", email: "ben@example.com", returnTo })
      )
    );
    takeCeremonyToken.mockResolvedValue("token");
    passkey.passkeySignInVerify.mockResolvedValue(NEW_SESSION);
    await destination(
      finishPasskeySignIn(CREDENTIAL, { askWhenSignedIn: false, returnTo })
    );
    expect(session.writeSessionCookie).toHaveBeenCalledTimes(2);
  });

  it("a passkey signs its owner in; a refusal gets the question if a session appeared", async () => {
    const page = { askWhenSignedIn: true, returnTo };
    takeCeremonyToken.mockResolvedValue("token");
    passkey.passkeySignInVerify.mockResolvedValue(NEW_SESSION);
    const url = await destination(finishPasskeySignIn(CREDENTIAL, page));
    expect(`${url?.pathname}${url?.search}`).toBe(`${returnTo}&account=ben`);

    passkey.passkeySignInVerify.mockImplementation(() => {
      signedInAs("ann");
      return Promise.reject(new AuthApiError(400, "Refused"));
    });
    expectQuestion(
      await destination(finishPasskeySignIn(CREDENTIAL, page)),
      returnTo
    );
  });

  it("'Continue as' goes on only for the account it named", async () => {
    signedInAs("ann");
    expectSignInPage(
      await destination(continueAsSignedIn(form({ account: "ann", returnTo }))),
      returnTo,
      "ann"
    );
    signedInAs("ben");
    expectQuestion(
      await destination(continueAsSignedIn(form({ account: "ann", returnTo }))),
      returnTo
    );
  });

  it("'Use another account' ends this browser's session and keeps the way back", async () => {
    signedInAs("ann");
    expectSignInPage(
      await destination(
        signInAsAnotherPerson(form({ account: "ann", returnTo }))
      ),
      returnTo
    );
    expect(session.clearForNextPerson).toHaveBeenCalledTimes(1);
  });

  it("'Use another account' stops when the browser could not be signed out", async () => {
    signedInAs("ann");
    session.clearForNextPerson.mockResolvedValue(false);
    const url = await destination(
      signInAsAnotherPerson(form({ account: "ann", returnTo }))
    );
    expect(`${url?.pathname}${url?.search}`).toBe("/signed-out?done=not-ended");
  });
});

it.each(["ann", ""])(
  "'Use another account' on a question about %j ends nobody else's session",
  async (account) => {
    signedInAs("ben");
    const returnTo = STAFF_APP;
    expectQuestion(
      await destination(signInAsAnotherPerson(form({ account, returnTo }))),
      returnTo
    );
    expect(session.clearForNextPerson).not.toHaveBeenCalled();
  }
);

it("never returns to an address outside the allowed list", async () => {
  signedInAs("ann");
  const returnTo = "https://evil.example/";
  for (const action of [
    askForCode("ben@example.com", returnTo),
    continueAsSignedIn(form({ account: "ann", returnTo })),
    signInAsAnotherPerson(form({ account: "ann", returnTo })),
    beginPasskeySignIn({ askWhenSignedIn: true, returnTo }),
  ]) {
    const url = await destination(action);
    expect(url?.origin).toBe("https://auth.test");
    expect(url?.searchParams.has("returnTo")).toBe(false);
  }
});

it("a second sign-in on a live session still gets its code", async () => {
  signedInAs("ann");
  expect(
    await destination(askForCode("ann@example.com", STAFF_APP, false))
  ).toBeNull();
  expect(authApiFetch).toHaveBeenCalledTimes(1);
});

it.each([401, 422])(
  "a cookie without a live session (%i) never blocks signing in",
  async (status) => {
    session.readSessionCookie.mockResolvedValue("old");
    session.exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(status, "No session")
    );
    expect(
      await destination(askForCode("ben@example.com", STAFF_APP))
    ).toBeNull();
    expect(authApiFetch).toHaveBeenCalledTimes(1);
  }
);

describe("when the auth service can't say who is signed in", () => {
  beforeEach(() => {
    session.readSessionCookie.mockResolvedValue("some-session");
    session.exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(503, "Down")
    );
  });

  it("no form goes on: nothing is sent or changed", async () => {
    const code = await askForCode("ben@example.com", STAFF_APP);
    expect(code.error).toContain("unavailable");
    expect(startCodeBrowser).not.toHaveBeenCalled();
    const used = await emailCodeAction(
      { ...initialEmailCodeState, step: "code" },
      form({
        ask_when_signed_in: "1",
        code: "123456",
        email: "ben@example.com",
      })
    );
    expect(used).toMatchObject({ step: "code" });
    expect(used.error).toContain("unavailable");
    expect(authApiFetch).not.toHaveBeenCalled();
    const password = await signInAction(
      initialSignInState,
      form({
        ask_when_signed_in: "1",
        email: "ben@example.com",
        password: "secret",
        returnTo: STAFF_APP,
      })
    );
    expect(password.error).toContain("Unable to reach");
    expect(session.createSession).not.toHaveBeenCalled();
    expect(
      await beginPasskeySignIn({ askWhenSignedIn: true, returnTo: STAFF_APP })
    ).toEqual({ ok: false, reason: "failed" });
    expect(setCeremonyToken).not.toHaveBeenCalled();
  });

  it("a passkey is not used, and an answer comes back to the question", async () => {
    const result = await finishPasskeySignIn(CREDENTIAL, {
      askWhenSignedIn: true,
      returnTo: STAFF_APP,
    });
    expect(result.ok).toBe(false);
    expect(takeCeremonyToken).not.toHaveBeenCalled();
    expectQuestion(
      await destination(
        continueAsSignedIn(form({ account: "ann", returnTo: STAFF_APP }))
      ),
      STAFF_APP
    );
  });
});

it("asks before it says that the password is missing", async () => {
  signedInAs("ann");
  const values = form({
    ask_when_signed_in: "1",
    email: "ben@example.com",
    password: " ",
    returnTo: STAFF_APP,
  });
  expectQuestion(
    await destination(signInAction(initialSignInState, values)),
    STAFF_APP
  );
});
