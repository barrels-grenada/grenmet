import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const authApiFetch = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("./auth-config", () => ({ getAuthConfig: () => ({}) }));

import { AuthApiError } from "@barrelsgd/auth";
import {
  continuePath,
  fetchAppLabel,
  handoffRequestFromReturnTo,
  parseHandoffRequest,
  startHandoff,
  withoutPrompt,
} from "./handoff";

const STATE = "s".repeat(32);
const request = { app: "events", state: STATE };

afterEach(() => vi.resetAllMocks());

describe("parseHandoffRequest", () => {
  it("accepts only a registry-shaped key and a long random state", () => {
    expect(parseHandoffRequest("events", STATE)).toEqual(request);
    expect(parseHandoffRequest("Events", STATE)).toBeNull();
    expect(parseHandoffRequest("events", "short")).toBeNull();
    expect(parseHandoffRequest("events/../x", STATE)).toBeNull();
    expect(parseHandoffRequest(null, STATE)).toBeNull();
    expect(continuePath(request)).toBe(`/continue?app=events&state=${STATE}`);
  });
});

const CHALLENGE = "c".repeat(43);
const REDIRECT = "https://salesbus.barrels.gd/auth/return";
const pkce = {
  codeChallenge: CHALLENGE,
  codeChallengeMethod: "S256",
  redirectUri: REDIRECT,
};

describe("public client (PKCE) requests", () => {
  it("keeps challenge and return address, and carries them through sign-in", () => {
    const parsed = parseHandoffRequest("salesbus", STATE, pkce);
    expect(parsed).toEqual({
      app: "salesbus",
      state: STATE,
      codeChallenge: CHALLENGE,
      redirectUri: REDIRECT,
    });
    const path = continuePath(parsed as NonNullable<typeof parsed>);
    expect(path).toContain("code_challenge_method=S256");
    expect(handoffRequestFromReturnTo(path)).toEqual(parsed);
  });

  it("refuses plain, a partial set and a malformed challenge", () => {
    for (const bad of [
      { ...pkce, codeChallengeMethod: "plain" },
      { ...pkce, codeChallengeMethod: null },
      { ...pkce, redirectUri: null },
      { ...pkce, codeChallenge: null },
      { ...pkce, codeChallenge: "short" },
    ]) {
      expect(parseHandoffRequest("salesbus", STATE, bad)).toBeNull();
    }
  });

  it("sends the challenge to FastAPI and redirects only to the address it returns", async () => {
    authApiFetch.mockResolvedValueOnce({
      code: "one-use",
      callback_url: REDIRECT,
    });
    const parsed = parseHandoffRequest("salesbus", STATE, pkce);
    const result = await startHandoff(
      parsed as NonNullable<typeof parsed>,
      "account-session"
    );
    expect(authApiFetch.mock.calls[0]?.[3]?.body).toEqual({
      session_token: "account-session",
      state: STATE,
      join: false,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      redirect_uri: REDIRECT,
    });
    expect(result).toEqual({
      kind: "redirect",
      url: `${REDIRECT}?code=one-use&state=${STATE}`,
    });
  });

  it("shows the unavailable notice when FastAPI refuses the address", async () => {
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(
        400,
        "That return address is not registered for this app."
      )
    );
    expect(
      await startHandoff(
        {
          app: "salesbus",
          state: STATE,
          codeChallenge: CHALLENGE,
          redirectUri: REDIRECT,
        },
        "account-session"
      )
    ).toEqual({ kind: "unavailable" });
  });
});

describe("prompt=login", () => {
  it("is read, carried in continuePath, and dropped by withoutPrompt", () => {
    const parsed = parseHandoffRequest("salesbus", STATE, {
      ...pkce,
      prompt: "login",
    });
    expect(parsed).toMatchObject({ promptLogin: true });
    const path = continuePath(parsed as NonNullable<typeof parsed>);
    expect(path).toContain("prompt=login");
    expect(handoffRequestFromReturnTo(path)).toMatchObject({
      promptLogin: true,
    });
    const plain = withoutPrompt(parsed as NonNullable<typeof parsed>);
    expect(plain.promptLogin).toBeUndefined();
    expect(continuePath(plain)).not.toContain("prompt");
  });

  it("ignores any other prompt value", () => {
    expect(
      parseHandoffRequest("salesbus", STATE, { ...pkce, prompt: "none" })
    ).not.toHaveProperty("promptLogin");
  });
});

describe("handoffRequestFromReturnTo", () => {
  it("reads the request only from a local /continue address", () => {
    expect(handoffRequestFromReturnTo(continuePath(request))).toEqual(request);
    expect(handoffRequestFromReturnTo("/security")).toBeNull();
    expect(handoffRequestFromReturnTo(null)).toBeNull();
    expect(
      handoffRequestFromReturnTo("/continue?app=events&state=short")
    ).toBeNull();
    expect(
      handoffRequestFromReturnTo(
        `https://auth.example.com${continuePath(request)}`
      )
    ).toBeNull();
    expect(
      handoffRequestFromReturnTo(`/continued?app=events&state=${STATE}`)
    ).toBeNull();
  });
});

describe("fetchAppLabel", () => {
  it("returns the registry's name", async () => {
    authApiFetch.mockResolvedValueOnce({ label: "Barrels Bookings" });
    expect(await fetchAppLabel("bookings", 1500)).toBe("Barrels Bookings");
    expect(authApiFetch.mock.calls[0]?.[1]).toBe("/auth/apps/bookings");
  });

  it("asks the fetch wrapper for the short timeout through its config", async () => {
    // The wrapper ignores a caller's abort signal; its timeout is a config
    // value. The real wait is exercised in app-label-timeout.test.ts.
    authApiFetch.mockResolvedValue({ label: "Barrels Bookings" });
    await fetchAppLabel("bookings", 1500);
    expect(authApiFetch.mock.calls[0]?.[0]).toEqual({ authApiTimeoutMs: 1500 });
    expect(authApiFetch.mock.calls[0]?.[3]).toBeUndefined();

    await fetchAppLabel("bookings");
    expect(authApiFetch.mock.calls[1]?.[0]).toEqual({});
  });

  it("returns null when the API fails", async () => {
    authApiFetch.mockRejectedValueOnce(new AuthApiError(404, "Unknown app"));
    expect(await fetchAppLabel("nope")).toBeNull();
  });
});

describe("startHandoff", () => {
  it("redirects to the registered callback with the code and state", async () => {
    authApiFetch.mockResolvedValueOnce({
      code: "one-use",
      callback_url: "https://events.barrels.gd/auth/callback",
    });
    const result = await startHandoff(request, "account-session");
    expect(result).toEqual({
      kind: "redirect",
      url: `https://events.barrels.gd/auth/callback?code=one-use&state=${STATE}`,
    });
    expect(authApiFetch.mock.calls[0]?.[3]).toEqual({
      body: { session_token: "account-session", state: STATE, join: false },
      method: "POST",
    });
  });

  it.each([
    [401, { kind: "sign-in" }],
    [404, { kind: "unavailable" }],
    [409, { kind: "join", label: "Barrels Events", request: false }],
    [403, { kind: "denied", label: "Barrels Events", detail: "No access" }],
  ])("maps a %s to the right screen", async (status, expected) => {
    authApiFetch
      .mockRejectedValueOnce(new AuthApiError(status, "No access"))
      .mockResolvedValueOnce({ label: "Barrels Events" });
    expect(await startHandoff(request, "account-session")).toEqual(expected);
  });

  it("asks staff apps to request access, then shows the wait", async () => {
    authApiFetch
      .mockRejectedValueOnce(
        new AuthApiError(409, "Request access to GMS Admin to continue.")
      )
      .mockResolvedValueOnce({ label: "GMS Admin" });
    expect(
      await startHandoff({ app: "gaa-admin", state: STATE }, "account-session")
    ).toEqual({ kind: "join", label: "GMS Admin", request: true });

    authApiFetch
      .mockRejectedValueOnce(
        new AuthApiError(
          403,
          "Your request is waiting for an administrator to approve it."
        )
      )
      .mockResolvedValueOnce({ label: "GMS Admin" });
    expect(
      await startHandoff({ app: "gaa-admin", state: STATE }, "account-session")
    ).toEqual({ kind: "pending", label: "GMS Admin" });
  });

  it("lets outages surface", async () => {
    authApiFetch.mockRejectedValueOnce(new AuthApiError(503, "down"));
    await expect(startHandoff(request, "account-session")).rejects.toThrow();
  });
});

it.each([
  [
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)",
    "mfa-enrol",
  ],
  [
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools",
    "mfa-enrol",
  ],
  [
    "Sign in again with your authenticator or recovery code before using privileged staff tools",
    "mfa-sign-in",
  ],
])(
  "routes MFA blocker to %s without an access-denied loop",
  async (detail, kind) => {
    authApiFetch.mockRejectedValueOnce(new AuthApiError(403, detail));
    expect(
      await startHandoff({ app: "gaa-admin", state: STATE }, "account-session")
    ).toEqual({ kind });
    expect(authApiFetch).toHaveBeenCalledTimes(1);
  }
);

it("maps the fresh-sign-in refusal to a reauthentication, never to access denied", async () => {
  authApiFetch.mockRejectedValueOnce(
    new AuthApiError(
      403,
      "Sign in again to open GMS Admin: it asks for a fresh sign-in.",
      [],
      "fresh_login_required"
    )
  );
  expect(
    await startHandoff({ app: "gaa-admin", state: STATE }, "account-session")
  ).toEqual({ kind: "reauth" });
});

it("maps the terms refusal to the Agree screen, never to access denied (#3661)", async () => {
  authApiFetch.mockRejectedValueOnce(
    new AuthApiError(
      403,
      "Agree to the current Terms and Privacy Notice to continue.",
      [],
      "terms_acceptance_required"
    )
  );
  expect(
    await startHandoff({ app: "events", state: STATE }, "account-session")
  ).toEqual({ kind: "agree" });
});
