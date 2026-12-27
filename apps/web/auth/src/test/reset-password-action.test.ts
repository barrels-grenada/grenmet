import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRedirect, mockCookiesSet, mockCookiesGet } = vi.hoisted(() => ({
  mockRedirect: vi.fn(),
  mockCookiesSet: vi.fn(),
  mockCookiesGet: vi.fn<(name: string) => { value: string } | undefined>(),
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

import { HttpResponse, http } from "msw";
import { forgotPasswordAction, resetPasswordAction } from "@/app/actions";
import {
  resetSignInBadLink,
  resetSignInMfaRequired,
  resetSignInSuccess,
  resetSignInWithoutSession,
} from "./handlers";
import { server } from "./msw-server";

const NOT_ACCEPTED = /not accepted/iu;
const START = { error: null, next: null, success: false } as const;
const RETURN_COOKIE = "auth_reset_return";
const ACCOUNT = "00000000-0000-4000-8000-000000000002";
const SESSION_COOKIE = "auth_session";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function cookiesSetWith(name: string): unknown[][] {
  return mockCookiesSet.mock.calls.filter((call) => call[0] === name);
}

describe("resetPasswordAction (#3085)", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockCookiesSet.mockClear();
    mockCookiesGet.mockReset();
  });

  it("signs the person in and sends them home with one password field", async () => {
    server.use(resetSignInSuccess);
    await resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );
    expect(cookiesSetWith(SESSION_COOKIE)).toHaveLength(1);
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("sends them back to where they started", async () => {
    server.use(resetSignInSuccess);
    mockCookiesGet.mockImplementation((name) =>
      name === RETURN_COOKIE ? { value: "/continue?app=gaa-admin" } : undefined
    );
    await resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );
    expect(mockRedirect).toHaveBeenCalledWith(
      `/continue?app=gaa-admin&account=${ACCOUNT}`
    );
    // The remembered address is used once.
    expect(cookiesSetWith(RETURN_COOKIE).at(-1)?.[1]).toBe("");
  });

  it("never follows an off-site address left in the cookie", async () => {
    server.use(resetSignInSuccess);
    mockCookiesGet.mockImplementation((name) =>
      name === RETURN_COOKIE
        ? { value: "https://evil.example.com/" }
        : undefined
    );
    await resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("asks for the authenticator code and changes nothing yet", async () => {
    server.use(resetSignInMfaRequired);
    const result = await resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );
    expect(result).toEqual({ error: null, next: "mfa", success: false });
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(cookiesSetWith(SESSION_COOKIE)).toHaveLength(0);
  });

  it("says when the authenticator code was not accepted", async () => {
    server.use(resetSignInMfaRequired);
    const result = await resetPasswordAction(
      { ...START, next: "mfa" },
      form({
        token: "link",
        new_password: "a-fresh-unlisted-phrase-7",
        totp_code: "000000",
      })
    );
    expect(result.next).toBe("mfa");
    expect(result.error).toMatch(NOT_ACCEPTED);
  });

  it("shows the refusal of a spent link and stays signed out", async () => {
    server.use(resetSignInBadLink);
    const result = await resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );
    expect(result.error).toBe(
      "Link expired or already used. Request a new link."
    );
    expect(result.next).toBeNull();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("reports success without a session for an account that cannot use a password yet", async () => {
    server.use(resetSignInWithoutSession);
    const result = await resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );
    expect(result).toEqual({ error: null, next: null, success: true });
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("needs only the one password field", async () => {
    const result = await resetPasswordAction(
      START,
      form({ token: "link", new_password: "" })
    );
    expect(result.error).toBe("New password is required.");
  });
});

describe("forgotPasswordAction remembers where the person was going (#3085)", () => {
  beforeEach(() => {
    mockCookiesSet.mockClear();
  });

  it("keeps a safe return address for the reset", async () => {
    server.use(
      http.post("http://localhost:8000/api/v1/auth/password/recovery", () =>
        HttpResponse.json({ message: "sent" })
      )
    );
    await forgotPasswordAction(
      { email: "", error: null, success: false },
      form({ email: "jane@example.com", returnTo: "/continue?app=gaa-admin" })
    );
    expect(cookiesSetWith(RETURN_COOKIE)[0]?.[1]).toBe(
      "/continue?app=gaa-admin"
    );
  });

  it("keeps nothing for an off-site address", async () => {
    server.use(
      http.post("http://localhost:8000/api/v1/auth/password/recovery", () =>
        HttpResponse.json({ message: "sent" })
      )
    );
    await forgotPasswordAction(
      { email: "", error: null, success: false },
      form({ email: "jane@example.com", returnTo: "https://evil.example.com" })
    );
    expect(cookiesSetWith(RETURN_COOKIE)).toHaveLength(0);
  });
});
