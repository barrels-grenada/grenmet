/** What has to come before a code can be asked for: two-step sign-in is missing. */
export type TwoStepProblem = "set-up" | "sign-in";

/**
 * Which of the two the words of a 403 name. The API has no code for them: these are the
 * first words of its two refusals (`require_mfa_session`, `src/auth/privileged_mfa.py`).
 */
export function twoStepProblemIn(detail: string): TwoStepProblem | null {
  if (detail.startsWith("Set up two-step verification")) return "set-up";
  if (detail.startsWith("Sign in again with your authenticator")) {
    return "sign-in";
  }
  return null;
}
