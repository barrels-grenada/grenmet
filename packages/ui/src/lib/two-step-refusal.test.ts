import { describe, expect, it } from "vitest";
import { twoStepProblemIn } from "./two-step-refusal";

describe("twoStepProblemIn", () => {
  // The two refusals of `require_mfa_session` (`src/auth/privileged_mfa.py`), whole.
  it.each([
    [
      "set-up",
      "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)",
    ],
    [
      "sign-in",
      "Sign in again with your authenticator or recovery code before using privileged staff tools",
    ],
  ])("knows %s", (problem, detail) => {
    expect(twoStepProblemIn(detail)).toBe(problem);
  });

  it.each(["", "Not enough permissions", "Sign in again"])(
    "leaves any other refusal alone: %j",
    (detail) => expect(twoStepProblemIn(detail)).toBeNull()
  );
});
