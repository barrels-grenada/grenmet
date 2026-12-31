// @vitest-environment jsdom

import { ERROR_REPORT_EVENT } from "@barrelsgd/pwa-kit/lib/report-error";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Problem } from "@/lib/problems";
import {
  invalidResponse,
  problemMessage,
  problemOf,
  sessionEnded,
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

const RE_AUTHENTICATOR_APP = /authenticator app/u;

function named(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("problemOf", () => {
  it("maps each status the sign-in can answer to one plain kind", () => {
    expect(problemOf(httpError(400), "t")).toEqual({ kind: "wrong-code" });
    expect(problemOf(httpError(401), "t")).toEqual({ kind: "session-ended" });
    expect(problemOf(httpError(403), "t")).toEqual({ kind: "forbidden" });
  });

  it("maps a refused sign-in redeem by its status alone", () => {
    const refused = (status: number) =>
      Object.assign(named("RedeemError"), { status });
    expect(problemOf(refused(400), "t")).toEqual({ kind: "sign-in-expired" });
    expect(problemOf(refused(403), "t")).toEqual({ kind: "forbidden" });
    expect(problemOf(refused(429), "t")).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 60,
    });
  });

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

  it("tells no signal apart from an ended session", () => {
    expect(problemOf(new TypeError("fetch failed"), "t")).toEqual({
      kind: "no-signal",
    });
    expect(problemOf(named("TimeoutError"), "t")).toEqual({
      kind: "no-signal",
    });
    expect(problemOf(sessionEnded(), "t")).toEqual({ kind: "session-ended" });
  });

  it("reports an unexpected error by area and class name, but not a bad answer", () => {
    const seen: unknown[] = [];
    const listen = (event: Event) => seen.push((event as CustomEvent).detail);
    window.addEventListener(ERROR_REPORT_EVENT, listen);

    expect(problemOf(httpError(500), "janitor-sign-in")).toEqual({
      kind: "failed",
    });
    expect(problemOf(invalidResponse(), "janitor-sign-in")).toEqual({
      kind: "failed",
    });
    window.removeEventListener(ERROR_REPORT_EVENT, listen);

    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen[0])).toContain("janitor-sign-in");
  });
});

describe("problemMessage", () => {
  it("has a plain sentence for every kind", () => {
    const kinds: Problem[] = [
      { kind: "rate-limited", retryAfterSeconds: 5 },
      { kind: "wrong-code" },
      { kind: "sign-in-expired" },
      { kind: "forbidden" },
      { kind: "session-ended" },
      { kind: "no-signal" },
      { kind: "label-old" },
      { kind: "scan-too-old" },
      { kind: "report-too-old" },
      { kind: "failed" },
    ];
    for (const problem of kinds) {
      expect(problemMessage(problem).length).toBeGreaterThan(10);
    }
    expect(problemMessage({ kind: "forbidden" })).toContain("supervisor");
  });
});
