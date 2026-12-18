// Opening a volunteer link: one call with the invite and device headers, checked
// against the generated schema. No account. The secret only ever goes in a header.

import type { VolunteerSession } from "@barrelsgd/api-client";
import {
  configureApiClient,
  eventsOpenScanVolunteer,
  eventsOpenScanVolunteerResponseSchema,
} from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";
import { invalidResponse, isHttpError, problemOf } from "@/organiser/errors";

const REQUEST_TIMEOUT_MS = 15_000;

/** Why the link did not open, as the screen needs to tell the cases apart. */
export type VolunteerProblem =
  /** 403: the link is already open on another phone. */
  | "other-device"
  /** 410: unknown, expired, revoked or its event ended (the API says one thing). */
  | "gone"
  /** 401 or 422: this is not a usable link. */
  | "bad-link"
  | "rate-limited"
  | "no-signal"
  | "failed";

export type VolunteerOutcome =
  | { readonly ok: true; readonly session: VolunteerSession }
  | { readonly ok: false; readonly problem: VolunteerProblem };

export async function openVolunteer(
  apiOrigin: string,
  secret: string,
  device: string
): Promise<VolunteerOutcome> {
  configureApiClient({ baseURL: apiOrigin, getHeaders: () => ({}) });
  try {
    const response = await eventsOpenScanVolunteer({
      headers: { "X-Scan-Invite": secret, "X-Scan-Device": device },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const parsed = eventsOpenScanVolunteerResponseSchema.safeParse(
      response.data
    );
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, session: parsed.data };
  } catch (error) {
    if (isHttpError(error)) {
      switch (error.status) {
        case 403:
          return { ok: false, problem: "other-device" };
        case 410:
          return { ok: false, problem: "gone" };
        case 401:
        case 422:
          return { ok: false, problem: "bad-link" };
        case 429:
          return { ok: false, problem: "rate-limited" };
        default:
      }
    }
    if (problemOf(error).kind === "no-signal") {
      return { ok: false, problem: "no-signal" };
    }
    // The error object carries no secret (it is in a header, not the message).
    reportError(error, "scan-volunteer-open");
    return { ok: false, problem: "failed" };
  }
}
