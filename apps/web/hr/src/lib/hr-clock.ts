import "server-only";

import {
  type ClockResult,
  clockRequestSchema,
  hrClockStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type ClockOutcome =
  | { ok: true; result: ClockResult }
  /** The API refused with a reason the person can act on. Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  | { ok: false; reason: "unavailable" };

const REFUSALS: Record<number, string> = {
  400: "This clock-in cannot be recorded for your shift.",
  403: "This clock point belongs to another department.",
  404: "This clock code is not valid. Ask your supervisor.",
  409: "You have no rostered shift to clock in to now.",
  422: "This clock code is not valid. Ask your supervisor.",
};

/**
 * Clock in or out (`POST /hr/attendance/clock`). The API records a pending
 * punch for the caller's own rostered shift; a supervisor approves it. The
 * idempotency key makes a double submit answer with the first result instead
 * of toggling arrival into departure. The code is never logged or reported.
 */
export async function clockAtSite(
  accessToken: string,
  token: string,
  idempotencyKey: string
): Promise<ClockOutcome> {
  const body = clockRequestSchema.safeParse({
    token,
    idempotency_key: idempotencyKey,
  });
  if (!body.success) {
    return { ok: false, reason: "refused", message: REFUSALS[404] ?? "" };
  }
  try {
    const result = await authApiFetch(
      getAuthConfig(),
      "/hr/attendance/clock",
      {
        parse: (payload: unknown) => hrClockStatus200Schema.parse(payload),
      },
      { accessToken, method: "POST", body: body.data }
    );
    return { ok: true, result };
  } catch (error) {
    const message = isAuthApiError(error) ? REFUSALS[error.status] : undefined;
    if (message) {
      return { ok: false, reason: "refused", message };
    }
    reportError(error, "hr-clock");
    return { ok: false, reason: "unavailable" };
  }
}
