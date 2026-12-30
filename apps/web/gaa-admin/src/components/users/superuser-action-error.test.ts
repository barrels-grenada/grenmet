import { NotSentError } from "@barrelsgd/ui/lib/not-sent";
import { expect, it } from "vitest";
import { describeSuperuserFailure, isRefusal } from "./superuser-action-error";

it("knows that a press without signal changed nothing", () => {
  expect(isRefusal(new NotSentError())).toBe(true);
  expect(describeSuperuserFailure(new NotSentError())).toMatchObject({
    message: "You are offline.",
    unexpected: false,
  });
});

it("does not know it for a call that left and got no answer", () => {
  expect(isRefusal(new TypeError("Failed to fetch"))).toBe(false);
  expect(
    describeSuperuserFailure(new TypeError("Failed to fetch")).unexpected
  ).toBe(true);
});

it.each([
  [
    "Sign in again with your authenticator or recovery code before using privileged staff tools",
    "This change was not made. It needs a sign-in with your authenticator code.",
    false,
  ],
  [
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)",
    "This change was not made. It needs two-step verification, which your account does not have yet. Set it up, then sign in again.",
    true,
  ],
  ["Not enough permissions", "Only a superuser can do this.", false],
])("says what a refusal is about: %s", (detail, message, mfaRequired) => {
  const error = Object.assign(new Error("refused"), {
    data: { detail },
    status: 403,
  });
  expect(describeSuperuserFailure(error)).toEqual({
    message,
    mfaRequired,
    unexpected: false,
  });
});
