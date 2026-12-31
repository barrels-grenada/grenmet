// @vitest-environment jsdom

import { ERROR_REPORT_EVENT } from "@barrelsgd/pwa-kit/lib/report-error";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidResponse, problemMessage, problemOf } from "@/lib/problems";

function httpError(status: number, retryAfter?: string, data?: unknown): Error {
  const error = new Error("http");
  error.name = "ResponseError";
  Object.assign(error, {
    status,
    data,
    response: new Response(null, {
      status,
      headers: retryAfter ? { "Retry-After": retryAfter } : {},
    }),
  });
  return error;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("problemOf", () => {
  it("maps each status to one plain kind", () => {
    expect(problemOf(httpError(400), "t")).toEqual({ kind: "wrong-code" });
    expect(problemOf(httpError(401), "t")).toEqual({ kind: "session-ended" });
    expect(problemOf(httpError(403), "t")).toEqual({ kind: "forbidden" });
    expect(problemOf(httpError(404), "t")).toEqual({ kind: "not-found" });
    expect(problemOf(httpError(409), "t")).toEqual({
      detail: "",
      kind: "conflict",
    });
    expect(problemOf(httpError(422), "t")).toEqual({ kind: "invalid" });
  });

  it("reads Retry-After, bounded, with a default", () => {
    expect(problemOf(httpError(429, "30"), "t")).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 30,
    });
    expect(problemOf(httpError(429), "t")).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 60,
    });
    expect(problemOf(httpError(429, "99999"), "t")).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 3600,
    });
  });

  it("treats no answer as no signal", () => {
    expect(problemOf(new TypeError("fetch failed"), "t")).toEqual({
      kind: "no-signal",
    });
  });

  it("reports an unexpected error and shows a plain failure", () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push(event);
    window.addEventListener(ERROR_REPORT_EVENT, listener);
    try {
      expect(problemOf(new Error("boom"), "carpark-test")).toEqual({
        kind: "failed",
      });
      expect(seen).toHaveLength(1);
    } finally {
      window.removeEventListener(ERROR_REPORT_EVENT, listener);
    }
  });

  it("does not report a response that did not match the schema", () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push(event);
    window.addEventListener(ERROR_REPORT_EVENT, listener);
    try {
      expect(problemOf(invalidResponse(), "t")).toEqual({ kind: "failed" });
      expect(seen).toHaveLength(0);
    } finally {
      window.removeEventListener(ERROR_REPORT_EVENT, listener);
    }
  });
});

describe("problemMessage", () => {
  it("states the wait in seconds for a rate limit", () => {
    expect(
      problemMessage({ kind: "rate-limited", retryAfterSeconds: 45 })
    ).toBe("Too many tries. Try again in 45 seconds.");
  });

  it("never shows a raw error", () => {
    expect(problemMessage({ kind: "failed" })).toBe(
      "Something went wrong. Try again."
    );
  });
});

const RE_AUTHENTICATOR_APP = /authenticator app/u;

describe("two-step sign-in", () => {
  it("tells a missing authenticator code apart from a wrong emailed code", () => {
    const needed = httpError(400, undefined, {
      detail: "Two-factor authentication code required or invalid",
    });
    expect(problemOf(needed, "t")).toEqual({ kind: "authenticator-needed" });
    expect(problemMessage({ kind: "authenticator-needed" })).toMatch(
      RE_AUTHENTICATOR_APP
    );
    expect(
      problemOf(
        httpError(400, undefined, {
          detail: "That code is wrong or has expired. Request a new one.",
        }),
        "t"
      )
    ).toEqual({ kind: "wrong-code" });
  });
});

describe("sign-in refusal", () => {
  it("tells an account with no access to Barrels Parking apart from a refused action", () => {
    expect(problemOf(httpError(403), "t", "verify")).toEqual({
      kind: "no-access",
    });
    expect(problemMessage({ kind: "no-access" })).toBe(
      "This account doesn't have access to Barrels Parking yet. Ask to join, and the business owner decides."
    );
    expect(problemOf(httpError(403), "t")).toEqual({ kind: "forbidden" });
  });
});
