import "server-only";

import { isAuthApiError } from "@barrelsgd/auth";
import { redirect } from "next/navigation";
import { reportError } from "@/lib/report-error";
import type { RoleFormState, RoleFormValues } from "@/lib/roles-form";
import { nextRoleState, noticeCodeFor, refusalFor } from "@/lib/roles-form";
import {
  STEP_UP_NOTICE,
  STEP_UP_PROBLEM_TEXT,
  stepUpRequired,
} from "@/lib/step-up";

// API failures are expected outcomes and become fixed wording. Anything that is not an
// API answer (a network or code fault) is rethrown to error.tsx. Server faults (5xx) are
// reported here because they are swallowed into a fallback.

function expectedFailure(error: unknown, area: string) {
  if (!isAuthApiError(error)) throw error;
  if (error.status === 401) redirect("/signin?sign_in=expired");
  if (error.status >= 500) reportError(error, area);
  return error;
}

/**
 * A refused write: the message for the form, the notice code for a redirect and
 * whether the code form must show. A step-up is read from the error code only.
 */
export function refusedWrite(
  error: unknown,
  area: string
): { message: string; notice: string; stepUp: boolean } {
  if (stepUpRequired(error)) {
    return {
      message: STEP_UP_PROBLEM_TEXT,
      notice: STEP_UP_NOTICE,
      stepUp: true,
    };
  }
  const failure = expectedFailure(error, area);
  return {
    message: refusalFor(failure.status, failure.detail),
    notice: noticeCodeFor(failure.status, failure.detail),
    stepUp: false,
  };
}

/** The next form state after a refused save: the message, the step-up flag and the sent values. */
export function refusedRoleState(
  previous: RoleFormState,
  error: unknown,
  area: string,
  values?: RoleFormValues
): RoleFormState {
  const refused = refusedWrite(error, area);
  return nextRoleState(previous, {
    message: refused.message,
    stepUp: refused.stepUp,
    ...(values ? { values } : {}),
  });
}

/** A section that could not be read. 403 keeps the refusal wording; others say so. */
export function unreadable(error: unknown, area: string): string {
  const failure = expectedFailure(error, area);
  if (failure.status === 403) {
    return refusalFor(403, failure.detail);
  }
  if (failure.status === 404) return "This could not be found.";
  return "This could not be loaded. Reload the page to try again.";
}
