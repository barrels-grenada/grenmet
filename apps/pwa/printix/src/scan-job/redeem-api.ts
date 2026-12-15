// Opening a Scan job with a grant link: one call, checked against the generated
// schema. The answer is the job and its own verification key; the key is kept in
// memory by the caller and never stored or shown.

import {
  eventsRedeemScanGrant,
  eventsRedeemScanGrantResponseSchema,
  type ScanJobOpened,
} from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";
import {
  invalidResponse,
  isHttpError,
  type Problem,
  problemOf,
} from "@/organiser/errors";
import type { OrganiserSession } from "@/organiser/session";

const REQUEST_TIMEOUT_MS = 15_000;

/** Why a link did not open, as the screen needs to tell the cases apart. */
export type RedeemProblem =
  /** 410: the link is unknown, expired or already used (the API says one thing for all three). */
  | { readonly kind: "gone" }
  /** 403: the account is not allowed to open this job (other organisation, or no door-scanning role). */
  | { readonly kind: "not-allowed" }
  /** 400 or 422: the link is not a Scan link. */
  | { readonly kind: "bad-link" }
  | { readonly kind: "other"; readonly problem: Problem };

export type RedeemOutcome =
  | { readonly ok: true; readonly job: ScanJobOpened }
  | { readonly ok: false; readonly problem: RedeemProblem };

/** Redeems the link for the signed-in person. */
export async function redeemGrant(
  session: OrganiserSession,
  token: string
): Promise<RedeemOutcome> {
  try {
    const data = await session.call(async () => {
      const response = await eventsRedeemScanGrant({
        body: { token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return response.data;
    });
    const parsed = eventsRedeemScanGrantResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, job: parsed.data };
  } catch (error) {
    if (isHttpError(error)) {
      if (error.status === 410) {
        return { ok: false, problem: { kind: "gone" } };
      }
      if (error.status === 403) {
        return { ok: false, problem: { kind: "not-allowed" } };
      }
      if (error.status === 400 || error.status === 422) {
        return { ok: false, problem: { kind: "bad-link" } };
      }
    }
    const problem = problemOf(error);
    if (problem.kind === "failed") {
      reportError(error, "scan-job-redeem");
    }
    return { ok: false, problem: { kind: "other", problem } };
  }
}
