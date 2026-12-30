import "server-only";

import type { JobRolesOutcome } from "@/lib/hr-job-roles";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import {
  confirmStepUp,
  parseStepUpCode,
  STEP_UP_MESSAGES,
} from "@/lib/hr-step-up";

const NEEDS_CODE =
  "Not saved yet: this needs a current code from your authenticator app. Enter it and save again.";
const NOT_HERE =
  "Not saved: one of these roles opens the Barrels admin console, so it can only be changed there.";

const MAYBE_SAVED =
  "We could not tell whether this was saved. The page shows what is stored now: check it before you try again.";

/** `stale`: the page is older than what is stored, so it has to be read again. */
export type CodedWrite<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; stale: boolean };

/**
 * Check the code in the form, when there is one, and then write. A code opens the
 * session for a few minutes, so it is asked for only when the API wants a fresh one.
 * The code is checked by the API on this session and never kept.
 */
export async function writeWithCode<T>(
  accessToken: string,
  data: FormData,
  noun: string,
  write: () => Promise<JobRolesOutcome<T>>
): Promise<CodedWrite<T>> {
  const typed = data.get("code");
  const given = typeof typed === "string" && typed.trim() !== "";
  if (given) {
    const code = parseStepUpCode(data);
    const result = code
      ? await confirmStepUp(accessToken, code, "other_admin")
      : "malformed";
    if (result !== "verified") {
      return { ok: false, message: STEP_UP_MESSAGES[result], stale: false };
    }
  }
  const outcome = await write();
  if (outcome.ok) {
    return outcome;
  }
  if (outcome.reason === "step-up") {
    return { ok: false, message: given ? NOT_HERE : NEEDS_CODE, stale: false };
  }
  if (outcome.reason === "stale") {
    return { ok: false, message: outcome.message, stale: true };
  }
  return {
    ok: false,
    // Without an answer nobody knows whether it was saved, so the page is read again.
    message:
      outcome.reason === "unavailable" && outcome.status === undefined
        ? MAYBE_SAVED
        : writeFailureMessage(outcome, noun),
    stale: outcome.reason === "unavailable",
  };
}
