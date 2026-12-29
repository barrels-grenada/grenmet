"use client";

import type { TwoStepProblem } from "@barrelsgd/ui/lib/two-step-refusal";
import { useSecurityUrl } from "./security-url";
import { TWO_STEP_NEEDED } from "./superuser-action-error";

/**
 * For a superuser who cannot be asked for a code yet: what is missing, and the way on.
 * The page around it gives the address with `SecurityUrlProvider`.
 * "Sign in again" can come back at once with an account session that is still in use and
 * did not use the authenticator: each piece of work keeps that session open (ADR-0086).
 * The change is then refused once more and nothing is opened. To give the code, the person
 * signs out and signs in with the authenticator.
 */
export function TwoStepNotice({
  problem,
  reading = false,
}: {
  problem: TwoStepProblem;
  reading?: boolean;
}) {
  const securityUrl = useSecurityUrl();
  const readMessage =
    problem === "set-up"
      ? "To load the staff lists, set up two-step verification, then sign in again."
      : "To load the staff lists, sign in with your authenticator code.";
  return (
    <p className="text-destructive text-sm" role="alert">
      {reading ? readMessage : TWO_STEP_NEEDED[problem]}{" "}
      {problem === "set-up" && securityUrl ? (
        <>
          <a className="underline" href={securityUrl}>
            Open account security
          </a>{" "}
        </>
      ) : null}
      <a className="underline" href="/signin">
        Sign in again
      </a>
    </p>
  );
}
