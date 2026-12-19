// Opening a Scan job with a grant link: one call, checked against the generated
// schema. The answer is the job and its own verification key; the key is kept in
// memory by the caller and never stored or shown.

import type { ScanJobOpened } from "@barrelsgd/api-client";
import {
  eventsRedeemScanGrant,
  eventsRedeemScanGrantResponseSchema,
} from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";
import type { Problem } from "@/organiser/errors";
import { invalidResponse, isHttpError, problemOf } from "@/organiser/errors";
import type { OrganiserSession } from "@/organiser/session";

const REQUEST_TIMEOUT_MS = 15_000;

/** Why a link did not open, as the screen needs to tell the cases apart. */
export type RedeemProblem =
  /** 410 SCAN_GRANT_USED: the link was already opened once. */
  | { readonly kind: "used" }
  /** 410 SCAN_GRANT_GONE, or a 410 with no code: expired, unknown or the job ended. */
  | { readonly kind: "gone" }
  /** 410 on "Try again" after a failed attempt: that attempt may have used the link. */
  | { readonly kind: "maybe-used" }
  /** 403 SCAN_WRONG_ORGANISATION: the account is not in the job's organisation. */
  | { readonly kind: "wrong-organisation" }
  /** 403 SCAN_NO_DOOR_ROLE: a member there, but without the door-scanning role. */
  | { readonly kind: "no-role" }
  /** 403 SCAN_ORGANISATION_UNAVAILABLE: suspended, or Events switched off. */
  | { readonly kind: "unavailable" }
  /** 403 with no code the screen knows: not allowed, reason unknown. */
  | { readonly kind: "not-allowed" }
  /** 400 or 422: the link is not a Scan link. */
  | { readonly kind: "bad-link" }
  | { readonly kind: "other"; readonly problem: Problem };

export type RedeemOutcome =
  | { readonly ok: true; readonly job: ScanJobOpened }
  | { readonly ok: false; readonly problem: RedeemProblem };

function codeOf(data: unknown): string | null {
  if (typeof data !== "object" || data === null || !("code" in data)) {
    return null;
  }
  return typeof data.code === "string" ? data.code : null;
}

function forbiddenKind(
  data: unknown
): "wrong-organisation" | "no-role" | "unavailable" | "not-allowed" {
  switch (codeOf(data)) {
    case "SCAN_WRONG_ORGANISATION":
      return "wrong-organisation";
    case "SCAN_NO_DOOR_ROLE":
      return "no-role";
    case "SCAN_ORGANISATION_UNAVAILABLE":
      return "unavailable";
    default:
      return "not-allowed";
  }
}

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
        const used = codeOf(error.data) === "SCAN_GRANT_USED";
        return { ok: false, problem: { kind: used ? "used" : "gone" } };
      }
      if (error.status === 403) {
        return { ok: false, problem: { kind: forbiddenKind(error.data) } };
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
