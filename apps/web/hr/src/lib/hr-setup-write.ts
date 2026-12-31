import "server-only";

import type { ClientInstance } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * How a setup write ended. A refusal the person can act on (400, 403, 404,
 * 409) carries the API's own sentence and is not reported; a body the schema
 * rejects is `invalid`; anything else is `unavailable` and goes to Sentry
 * under `scope` (never with names or dates).
 */
export type WriteOutcome<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason: "refused";
      /** The API wants a fresh authenticator code first. */
      needsCode?: true;
      message: string;
    }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "unavailable"; status?: 413 };

export async function runWrite<T>(
  scope: string,
  call: () => Promise<T>
): Promise<WriteOutcome<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    const apiError = isAuthApiError(error) ? error : undefined;
    if (apiError) {
      if (apiError.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if ([400, 403, 404, 409].includes(apiError.status)) {
        return {
          ok: false,
          reason: "refused",
          message: apiError.detail,
          ...(apiError.code === "step_up_required" && { needsCode: true }),
        };
      }
    }
    reportError(error, scope);
    // Only a body that is too large has something the person can do about it.
    return apiError?.status === 413
      ? { ok: false, reason: "unavailable", status: 413 }
      : { ok: false, reason: "unavailable" };
  }
}

/** `runWrite` for one generated operation, with a client made for this request only. */
export function sendHr<T>(
  scope: string,
  accessToken: string,
  write: (client: ClientInstance) => Promise<T>,
  timeoutMs?: number
): Promise<WriteOutcome<T>> {
  return runWrite(scope, async () =>
    write(await requestApiClient(getAuthConfig(), { accessToken, timeoutMs }))
  );
}

/** The sentence a form shows for a failed write. */
export function writeFailureMessage(
  outcome: Exclude<WriteOutcome<unknown>, { ok: true }>,
  noun: string
): string {
  if (outcome.reason === "refused") {
    return outcome.message;
  }
  if (outcome.reason === "invalid") {
    return `Check the ${noun} details and try again.`;
  }
  return `We could not save this ${noun} just now. Try again.`;
}
