// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Problem } from "@/organiser/errors";
import {
  ENROLMENT_REQUIRED_CODE,
  problemMessage,
  problemOf,
} from "@/organiser/errors";
import { OrganiserSession, SESSION_STORAGE_KEY } from "@/organiser/session";
import { redeemSignIn } from "@/organiser/sign-in";
import { json, loginBody, ORIGIN, routeFetch } from "@/test/organiser-fetch";

const REDEEM = "POST /api/v1/auth/apps/ticketing/handoff/redeem";
const AUTH = "https://auth.example.test";
const RETURN = {
  code: "one-use-code-0123456789",
  state: "state-value-0123456789",
  verifier: "v".repeat(43),
};

/** Swaps the one-use code and the verifier, as the page does after a return. */
function redeem(session: OrganiserSession) {
  return redeemSignIn(session, ORIGIN, AUTH, RETURN);
}

/** Codes and jargon the screens must never show a person. */
const INTERNAL_WORDS = /mfa_|_|\bOTP\b|\bAPI\b/u;

function newSession(): OrganiserSession {
  return new OrganiserSession({
    origin: ORIGIN,
    storage: window.sessionStorage,
  });
}

/** A 400/403/429 answer with the API's error envelope. */
function apiError(status: number, body: unknown, headers?: HeadersInit) {
  return json(status, body, headers);
}

/** A fake of the API client's ResponseError, for mapping tests that need no fetch. */
function responseError(
  status: number,
  data: unknown,
  headers?: Record<string, string>
): Error {
  const error = new Error(`HTTP ${status}`) as Error & {
    status: number;
    data: unknown;
    response: Response;
  };
  error.name = "ResponseError";
  error.status = status;
  error.data = data;
  error.response = new Response(null, { status, headers });
  return error;
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("problemOf: sign-in answers", () => {
  it("reads a wrong authenticator code from the two-factor message", () => {
    expect(
      problemOf(
        responseError(400, {
          detail: "Two-factor authentication code required or invalid",
        })
      )
    ).toEqual({ kind: "authenticator-wrong" });
  });

  it("reads a wrong or expired emailed code", () => {
    expect(
      problemOf(
        responseError(400, {
          detail: "That code is wrong or has expired. Request a new one.",
        })
      )
    ).toEqual({ kind: "email-code-wrong" });
  });

  it("says the account is not set up for Printix when the team has not given access", () => {
    expect(
      problemOf(
        responseError(403, {
          detail: "Ask the team to give you access to this app.",
        })
      )
    ).toEqual({ kind: "not-set-up" });
    expect(
      problemOf(
        responseError(403, {
          detail: "This account can't sign in to this app.",
        })
      )
    ).toEqual({ kind: "not-set-up" });
  });

  it("asks for an authenticator when none is enrolled (the stable enrolment code)", () => {
    expect(
      problemOf(
        responseError(403, {
          detail: `Set up two-step verification first (${ENROLMENT_REQUIRED_CODE})`,
        })
      )
    ).toEqual({ kind: "no-authenticator" });
  });

  it("gives rate limiting its own message, with the server's wait", () => {
    expect(
      problemOf(
        responseError(429, { error: "slow down" }, { "Retry-After": "120" })
      )
    ).toEqual({ kind: "rate-limited", retryAfterSeconds: 120 });
    expect(problemOf(responseError(429, {}))).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 60,
    });
  });

  it("treats a request with no answer as no signal, and an unknown answer as a failure", () => {
    expect(problemOf(new TypeError("Failed to fetch"))).toEqual({
      kind: "no-signal",
    });
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    expect(problemOf(timeout)).toEqual({ kind: "no-signal" });
    expect(problemOf(responseError(500, { detail: "boom" }))).toEqual({
      kind: "failed",
    });
    expect(problemOf(responseError(418, {}))).toEqual({ kind: "failed" });
  });

  it("maps the statuses the screens name", () => {
    expect(problemOf(responseError(422, {}))).toEqual({ kind: "rejected" });
    expect(problemOf(responseError(503, {}))).toEqual({ kind: "unavailable" });
    expect(problemOf(responseError(401, {}))).toEqual({
      kind: "session-ended",
    });
  });

  it("never gives a plain-words message that carries a code or an abbreviation", () => {
    const problems: Problem[] = [
      { kind: "rate-limited", retryAfterSeconds: 60 },
      { kind: "rejected" },
      { kind: "email-code-wrong" },
      { kind: "authenticator-wrong" },
      { kind: "not-set-up" },
      { kind: "no-authenticator" },
      { kind: "authenticator-session" },
      { kind: "forbidden" },
      { kind: "not-found" },
      { kind: "session-ended" },
      { kind: "no-signal" },
      { kind: "unavailable" },
      { kind: "failed" },
    ];
    for (const problem of problems) {
      expect(problemMessage(problem)).not.toMatch(INTERNAL_WORDS);
    }
  });
});

describe("redeemSignIn", () => {
  it("sends the code, the verifier and the exact return address to the ticketing app", async () => {
    const session = newSession();
    const spy = routeFetch({
      [REDEEM]: () => json(200, loginBody({ sessionToken: "s".repeat(43) })),
    });

    const outcome = await redeem(session);

    expect(outcome).toEqual({ ok: true, value: true });
    const body = await spy.mock.calls[0]?.[0].json();
    expect(body).toEqual({
      code: RETURN.code,
      code_verifier: RETURN.verifier,
      redirect_uri: `${window.location.origin}/organiser`,
      state: RETURN.state,
    });
  });

  it("stores the session token in sessionStorage on success, and nothing else", async () => {
    const session = newSession();
    routeFetch({
      [REDEEM]: () =>
        json(
          200,
          loginBody({ sessionToken: "t".repeat(43), accessToken: "ACCESS-X" })
        ),
    });

    await redeem(session);

    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBe(
      "t".repeat(43)
    );
    expect(window.sessionStorage.length).toBe(1);
    expect(window.localStorage.length).toBe(0);
    expect(session.authorisation()).toEqual({
      Authorization: "Bearer ACCESS-X",
    });
  });

  it("maps a refused redeem by its status alone", async () => {
    const cases: [number, Problem][] = [
      [400, { kind: "sign-in-expired" }],
      [403, { kind: "forbidden" }],
      [429, { kind: "rate-limited", retryAfterSeconds: 60 }],
    ];
    for (const [status, expected] of cases) {
      routeFetch({ [REDEEM]: () => apiError(status, { detail: "x" }) });
      expect(await redeem(newSession())).toEqual({
        ok: false,
        problem: expected,
      });
      vi.unstubAllGlobals();
    }
    expect(window.sessionStorage.length).toBe(0);
  });

  it("reports an unexpected answer as a failure, and does not store a session", async () => {
    const session = newSession();
    const reported = vi.fn();
    window.addEventListener("pwa:error", reported);
    routeFetch({
      [REDEEM]: () => json(200, { unexpected: true }),
    });

    const outcome = await redeem(session);

    expect(outcome).toEqual({ ok: false, problem: { kind: "failed" } });
    expect(window.sessionStorage.length).toBe(0);
    expect(session.hasSession()).toBe(false);
    expect(reported).toHaveBeenCalledTimes(1);
    window.removeEventListener("pwa:error", reported);
  });
});

describe("the no-authenticator answer", () => {
  const MESSAGE =
    "Add an authenticator at account.barrels.gd/security first, then sign in here again.";

  it("prefers the structured code over the text", () => {
    expect(
      problemOf(
        responseError(403, {
          code: "authenticator_required",
          detail: "Something unrelated",
        })
      )
    ).toEqual({ kind: "no-authenticator" });
  });

  it("reads the code from the end of the text when the body has no code field", () => {
    expect(
      problemOf(
        responseError(403, {
          detail: "Set up two-step verification first (authenticator_required)",
        })
      )
    ).toEqual({ kind: "no-authenticator" });
  });

  it("never shows the raw code, in either form", () => {
    expect(problemMessage({ kind: "no-authenticator" })).toBe(MESSAGE);
    expect(problemMessage({ kind: "no-authenticator" })).not.toContain(
      "authenticator_required"
    );
  });
});

describe("rate-limit wording", () => {
  it("states the wait in the server's seconds", () => {
    expect(
      problemMessage({ kind: "rate-limited", retryAfterSeconds: 60 })
    ).toBe("Too many attempts. Try again in 60 seconds.");
    expect(problemMessage({ kind: "rate-limited", retryAfterSeconds: 1 })).toBe(
      "Too many attempts. Try again in 1 second."
    );
  });
});

describe("a sign-in answer with an unreadable expiry", () => {
  it("is refused rather than renewed on every call", async () => {
    const session = newSession();
    const body = loginBody({ sessionToken: "t".repeat(43) });
    routeFetch({
      [REDEEM]: () =>
        json(200, { ...body, access_token_expires_at: "not a time" }),
    });
    const outcome = await redeem(session);
    expect(outcome).toEqual({ ok: false, problem: { kind: "failed" } });
    expect(session.hasSession()).toBe(false);
    expect(window.sessionStorage.length).toBe(0);
  });
});
