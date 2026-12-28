"use client";

import type { TwoStepProblem } from "@barrelsgd/ui/lib/two-step-refusal";
import { useSecurityUrl } from "./security-url";
import { TWO_STEP_NEEDED } from "./superuser-action-error";

/**
 * For a superuser who cannot be asked for a code yet: what is missing, and the way on.
 * The page around it gives the address with `SecurityUrlProvider`.
 * "Sign in again" can come back at once with an account session of the last ten minutes
 * that did not use the authenticator. The change is then refused once more, nothing is
 * opened, and after those ten minutes the link asks for a new sign-in.
 */
export function TwoStepNotice({ problem }: { problem: TwoStepProblem }) {
  const securityUrl = useSecurityUrl();
  return (
    <p className="text-destructive text-sm" role="alert">
      {TWO_STEP_NEEDED[problem]}{" "}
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
