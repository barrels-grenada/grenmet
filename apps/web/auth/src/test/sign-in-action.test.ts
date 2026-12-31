import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RE_UNABLE_TO_REACH = /unable to reach/iu;
const RE_REQUIRED = /required/iu;
const RE_NOT_ACCEPTED = /not accepted/iu;

// vi.hoisted ensures these are available when vi.mock factories are hoisted.
const { mockRedirect, mockCookiesSet, mockCookiesGet } = vi.hoisted(() => ({
  mockRedirect: vi.fn(),
  mockCookiesSet: vi.fn(),
  mockCookiesGet: vi
    .fn<() => { value: string } | undefined>()
    .mockReturnValue(undefined),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    set: mockCookiesSet,
    get: mockCookiesGet,
  }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));
vi.mock("posthog-node", () => ({
  PostHog: vi.fn().mockImplementation(() => ({
    capture: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  })),
}));

import {
  signInAction,
  signOutAction,
  signOutThisDeviceAction,
} from "@/app/actions";
import { markOfSession } from "@/lib/session-mark";
import {
  sessionUnknown,
  signedInAs,
  signInAwaitingApproval,
  signInBadCredentials,
  signInClosedAccount,
  signInMalformedResponse,
  signInMfaRequired,
  signInServiceDown,
  signInSuccess,
  signOutAllFailure,
  signOutDown,
  watchSignOut,
} from "./handlers";
import { server } from "./msw-server";

const TO_HOME = /^redirect:\/$/u;
const TO_TRY_AGAIN = /^redirect:\/signed-out\?done=not-ended$/u;
const TO_THE_QUESTION = /^redirect:\/\?ask=1$/u;
const TO_PLAIN_SIGNED_OUT = /^redirect:\/signed-out$/u;

const JANE = "00000000-0000-4000-8000-000000000002";
const OTHER = "00000000-0000-4000-8000-000000000009";
const TO_TRY_EVERYWHERE_AGAIN = `redirect:/signed-out?done=not-ended&account=${JANE}&try=all`;

function makeFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe("signInAction", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockCookiesSet.mockClear();
  });

  it("writes the session cookie and redirects on valid credentials", async () => {
    server.use(signInSuccess);
    await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "secret" })
    );
    expect(mockCookiesSet).toHaveBeenCalledOnce();
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("returns to a hand-off with the id of the account that signed in", async () => {
    server.use(signInSuccess);
    await signInAction(
      { email: "", error: null, next: null },
      makeFormData({
        email: "jane@example.com",
        password: "secret",
        returnTo: "/continue?app=salesbus",
      })
    );
    expect(mockRedirect).toHaveBeenCalledWith(
      "/continue?app=salesbus&account=00000000-0000-4000-8000-000000000002"
    );
  });

  it("redirects to returnTo when provided", async () => {
    server.use(signInSuccess);
    await signInAction(
      { email: "", error: null, next: null },
      makeFormData({
        email: "jane@example.com",
        password: "secret",
        returnTo: "/dashboard",
      })
    );
    expect(mockRedirect).toHaveBeenCalledWith("/dashboard");
  });

  it("uses the local fallback for an external-looking path", async () => {
    server.use(signInSuccess);
    await signInAction(
      { email: "", error: null, next: null },
      makeFormData({
        email: "jane@example.com",
        password: "secret",
        returnTo: "/\\evil.example.com/steal",
      })
    );
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("returns error for bad credentials", async () => {
    server.use(signInBadCredentials);
    const result = await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "wrong" })
    );
    expect(result.error).toBe("Incorrect email or password");
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("asks for the authenticator code without an error on the first attempt", async () => {
    server.use(signInMfaRequired);
    const result = await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "secret" })
    );
    expect(result).toEqual({
      email: "jane@example.com",
      error: null,
      next: "mfa",
    });
  });

  it("offers the way back when the owner closed the account (#5140)", async () => {
    server.use(signInClosedAccount);
    const result = await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "secret" })
    );
    expect(result).toEqual({
      closed: true,
      email: "jane@example.com",
      error: "This account is closed. You can still bring it back.",
      next: null,
    });
    expect(mockCookiesSet).not.toHaveBeenCalled();
  });

  it("reports a rejected authenticator code and stays on the code step", async () => {
    server.use(signInMfaRequired);
    const result = await signInAction(
      { email: "", error: null, next: "mfa" },
      makeFormData({
        email: "jane@example.com",
        password: "secret",
        totp_code: "000000",
      })
    );
    expect(result.next).toBe("mfa");
    expect(result.error).toMatch(RE_NOT_ACCEPTED);
  });

  it("does not offer verification for accounts awaiting approval", async () => {
    server.use(signInAwaitingApproval);
    const result = await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "secret" })
    );
    expect(result.next).toBeNull();
    expect(result.error).toBe(
      "Your registration is awaiting administrator approval"
    );
  });

  it("reports a malformed 200 response as an unavailable auth service", async () => {
    server.use(signInMalformedResponse);
    const result = await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "secret" })
    );
    expect(result.error).toMatch(RE_UNABLE_TO_REACH);
  });

  it("returns error when auth service is unreachable", async () => {
    server.use(signInServiceDown);
    const result = await signInAction(
      { email: "", error: null, next: null },
      makeFormData({ email: "jane@example.com", password: "secret" })
    );
    expect(result.error).toMatch(RE_UNABLE_TO_REACH);
  });

  it("returns validation error when fields are empty", async () => {
    const result = await signInAction(
      { email: "", error: null, next: null },
      new FormData()
    );
    expect(result.error).toMatch(RE_REQUIRED);
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});

function expectCookieCleared() {
  expect(mockCookiesSet).toHaveBeenCalledOnce();
  expect(mockCookiesSet).toHaveBeenCalledWith(
    expect.any(String),
    "",
    expect.objectContaining({ maxAge: 0 })
  );
}

describe("signOutAction", () => {
  beforeEach(() => {
    mockRedirect.mockReset();
    mockRedirect.mockImplementation((url: string) => {
      throw new Error(`redirect:${url}`);
    });
    mockCookiesSet.mockClear();
    mockCookiesGet.mockReturnValue({ value: "tok_test" });
  });
  afterEach(() => {
    mockRedirect.mockReset();
    mockCookiesGet.mockReset();
  });

  it("ends every session of the account the form was drawn for", async () => {
    const ended = watchSignOut();
    server.use(signedInAs(JANE));
    await expect(
      signOutAction(makeFormData({ account: JANE }))
    ).rejects.toThrow(TO_HOME);
    expect(ended).toEqual(["all"]);
    expectCookieCleared();
  });

  it("lands on the everywhere page when the form asks for it", async () => {
    const ended = watchSignOut();
    server.use(signedInAs(JANE));
    await expect(
      signOutAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow("redirect:/signed-out?all=1");
    expect(ended).toEqual(["all"]);
  });

  it("ends nothing when another account is signed in now", async () => {
    const ended = watchSignOut();
    server.use(signedInAs(OTHER));
    await expect(
      signOutAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow(TO_THE_QUESTION);
    expect(ended).toEqual([]);
    expect(mockCookiesSet).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>]>([
    ["no account", {}],
    ["an empty account", { account: "" }],
  ])(
    "ends this browser's session only for a form with %s",
    async (_, field) => {
      const ended = watchSignOut();
      server.use(signedInAs(JANE));
      await expect(
        signOutAction(makeFormData({ ...field, returnTo: "/signed-out?all=1" }))
      ).rejects.toThrow(TO_PLAIN_SIGNED_OUT);
      expect(ended).toEqual(["one"]);
      expectCookieCleared();
    }
  );

  it("ends nothing yet when the auth service can't say who is signed in, and asks to try again", async () => {
    const ended = watchSignOut();
    server.use(sessionUnknown(503));
    await expect(
      signOutAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow(TO_TRY_EVERYWHERE_AGAIN);
    expect(ended).toEqual([]);
    expect(mockCookiesSet).not.toHaveBeenCalled();
  });

  it("ends this browser's session when the account is refused", async () => {
    const ended = watchSignOut();
    server.use(sessionUnknown(403));
    await expect(
      signOutAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow(TO_PLAIN_SIGNED_OUT);
    expect(ended).toEqual(["one"]);
    expectCookieCleared();
  });

  it("ends a session that is only past its hour, so no staff app is unlocked later", async () => {
    const ended = watchSignOut();
    server.use(sessionUnknown(401));
    await expect(
      signOutAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow(TO_PLAIN_SIGNED_OUT);
    expect(ended).toEqual(["one"]);
    expectCookieCleared();
  });

  it.each(["/signed-out?all=1", "/signed-out"])(
    "keeps the sign-in for another try when the API call fails (%s)",
    async (returnTo) => {
      server.use(signedInAs(JANE), signOutAllFailure);
      await expect(
        signOutAction(makeFormData({ account: JANE, returnTo }))
      ).rejects.toThrow(TO_TRY_EVERYWHERE_AGAIN);
      expect(mockCookiesSet).not.toHaveBeenCalled();
    }
  );

  it("does not claim every session ended when there is no session cookie", async () => {
    const ended = watchSignOut();
    mockCookiesGet.mockReturnValue(undefined);
    await expect(
      signOutAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow(TO_PLAIN_SIGNED_OUT);
    expect(ended).toEqual([]);
  });
});

describe("signOutThisDeviceAction", () => {
  beforeEach(() => {
    mockRedirect.mockReset();
    mockRedirect.mockImplementation((url: string) => {
      throw new Error(`redirect:${url}`);
    });
    mockCookiesSet.mockClear();
    mockCookiesGet.mockReturnValue({ value: "tok_test" });
  });
  afterEach(() => {
    mockRedirect.mockReset();
    mockCookiesGet.mockReset();
  });

  it("lands on its own page, never the everywhere one", async () => {
    const ended = watchSignOut();
    server.use(signedInAs(JANE));
    await expect(
      signOutThisDeviceAction(
        makeFormData({ account: JANE, returnTo: "/signed-out?all=1" })
      )
    ).rejects.toThrow("redirect:/signed-out?done=phone");
    expect(ended).toEqual(["one"]);
    expectCookieCleared();
  });

  it("ends nothing when another account is signed in now", async () => {
    const ended = watchSignOut();
    server.use(signedInAs(OTHER));
    await expect(
      signOutThisDeviceAction(makeFormData({ account: JANE }))
    ).rejects.toThrow(TO_THE_QUESTION);
    expect(ended).toEqual([]);
    expect(mockCookiesSet).not.toHaveBeenCalled();
  });

  it("keeps the sign-in for another try when the auth service is down", async () => {
    server.use(sessionUnknown(503), signOutDown);
    await expect(
      signOutThisDeviceAction(makeFormData({ account: JANE }))
    ).rejects.toThrow(TO_TRY_AGAIN);
    expect(mockCookiesSet).not.toHaveBeenCalled();
  });
});

describe("a sign-out form that was drawn for another session", () => {
  const DRAWN_BEFORE = markOfSession("tok_before");
  const DRAWN_NOW = markOfSession("tok_test");

  beforeEach(() => {
    mockRedirect.mockReset();
    mockRedirect.mockImplementation((url: string) => {
      throw new Error(`redirect:${url}`);
    });
    mockCookiesSet.mockClear();
    mockCookiesGet.mockReturnValue({ value: "tok_test" });
  });
  afterEach(() => {
    mockRedirect.mockReset();
    mockCookiesGet.mockReset();
  });

  it.each<[string, Record<string, string>, ReturnType<typeof signedInAs>]>([
    ["names no account", {}, signedInAs(OTHER)],
    ["is sent in an outage", { account: JANE }, sessionUnknown(503)],
    ["finds a locked sign-in", { account: JANE }, sessionUnknown(401)],
    ["finds a refused account", { account: JANE }, sessionUnknown(403)],
  ])("ends nothing and asks when it %s", async (_, field, who) => {
    for (const action of [signOutAction, signOutThisDeviceAction]) {
      const ended = watchSignOut();
      server.use(who);
      await expect(
        action(makeFormData({ ...field, session: DRAWN_BEFORE }))
      ).rejects.toThrow(TO_THE_QUESTION);
      expect(ended).toEqual([]);
    }
    expect(mockCookiesSet).not.toHaveBeenCalled();
  });

  it("still counts when the same person signed in again", async () => {
    const ended = watchSignOut();
    server.use(signedInAs(JANE));
    await expect(
      signOutThisDeviceAction(
        makeFormData({ account: JANE, session: DRAWN_BEFORE })
      )
    ).rejects.toThrow("redirect:/signed-out?done=phone");
    expect(ended).toEqual(["one"]);
  });

  it.each<[string, ReturnType<typeof signedInAs>]>([
    ["without a name", signedInAs(OTHER)],
    ["in an outage", sessionUnknown(503)],
    ["for a locked sign-in", sessionUnknown(401)],
  ])("ends the session it was drawn for, %s", async (_, who) => {
    const ended = watchSignOut();
    server.use(who);
    await expect(
      signOutThisDeviceAction(makeFormData({ session: DRAWN_NOW }))
    ).rejects.toThrow("redirect:/signed-out?done=phone");
    expect(ended).toEqual(["one"]);
    expectCookieCleared();
  });
});
