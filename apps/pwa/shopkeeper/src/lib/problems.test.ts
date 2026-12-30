// @vitest-environment jsdom

import { ERROR_REPORT_EVENT } from "@barrelsgd/pwa-kit/lib/report-error";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  invalidResponse,
  problemMessage,
  problemOf,
  voidProblemMessage,
} from "@/lib/problems";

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
      expect(problemOf(new Error("boom"), "shopkeeper-test")).toEqual({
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

describe("problemOf for a refused sign-in redeem", () => {
  it("says no access for 403, rate limited for 429, otherwise that the sign-in did not finish", () => {
    const redeem = (status: number) =>
      Object.assign(new Error("redeem"), { name: "RedeemError", status });
    expect(problemOf(redeem(403), "x", "verify")).toEqual({
      kind: "no-access",
    });
    expect(problemOf(redeem(429), "x", "verify").kind).toBe("rate-limited");
    expect(problemOf(redeem(400), "x", "verify")).toEqual({
      kind: "sign-in-expired",
    });
    expect(problemMessage({ kind: "sign-in-expired" })).toContain(
      "did not finish or has expired"
    );
  });
});

describe("problemMessage", () => {
  it("states the wait in seconds for a rate limit", () => {
    expect(
      problemMessage({ kind: "rate-limited", retryAfterSeconds: 45 })
    ).toBe("Too many tries. Try again in 45 seconds.");
  });

  it("words a conflict about a void as a void, not as an edited sale", () => {
    expect(voidProblemMessage({ kind: "conflict" })).toContain("void");
    expect(problemMessage({ kind: "conflict" })).not.toContain("void");
    expect(voidProblemMessage({ kind: "forbidden" })).toBe(
      problemMessage({ kind: "forbidden" })
    );
  });

  it("says when the products have not loaded", () => {
    expect(problemMessage({ kind: "catalogue-missing" })).toContain(
      "Products have not loaded yet"
    );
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
  it("tells an account with no access to Shop Keeper apart from a refused action", () => {
    expect(problemOf(httpError(403), "t", "verify")).toEqual({
      kind: "no-access",
    });
    expect(problemMessage({ kind: "no-access" })).toBe(
      "This account doesn't have access to Shop Keeper yet. Ask to join, and the business owner decides."
    );
    expect(problemOf(httpError(403), "t")).toEqual({ kind: "forbidden" });
  });
});
