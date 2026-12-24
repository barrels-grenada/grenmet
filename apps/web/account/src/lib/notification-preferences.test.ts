import { NOT_SENT, NotSentError } from "@barrelsgd/ui/lib/not-sent";
import { describe, expect, it } from "vitest";
import {
  preferenceErrorMessage,
  shouldReportPreferenceError,
} from "./notification-preferences";

describe("preferenceErrorMessage", () => {
  it("says what to do for each refusal and never echoes the API", () => {
    expect(preferenceErrorMessage({ status: 401 })).toContain("Sign in again");
    expect(preferenceErrorMessage({ status: 403 })).toContain("authenticator");
    expect(
      preferenceErrorMessage({ status: 400, data: { detail: "secret-key" } })
    ).toBe("That notification cannot be turned off.");
    expect(preferenceErrorMessage({ status: 429 })).toContain("Wait a minute");
    expect(preferenceErrorMessage(new NotSentError())).toBe(NOT_SENT);
    expect(preferenceErrorMessage(new Error("boom"))).toBe(
      "Your choice could not be saved. Try again."
    );
    expect(preferenceErrorMessage(null)).toBe(
      "Your choice could not be saved. Try again."
    );
  });
});

describe("shouldReportPreferenceError", () => {
  it("reports server and network failures only", () => {
    expect(shouldReportPreferenceError({ status: 400 })).toBe(false);
    expect(shouldReportPreferenceError({ status: 401 })).toBe(false);
    expect(shouldReportPreferenceError({ status: 500 })).toBe(true);
    expect(shouldReportPreferenceError(new Error("offline"))).toBe(true);
  });
});
