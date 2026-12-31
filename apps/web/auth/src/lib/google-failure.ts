import { ResponseError } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { isAccountClosed } from "./closed-account";

/**
 * The detail the API sends with its 403 when no active Barrels account is available
 * for the Google email (switched off, erased, suppressed, or not allowed to be created). Copied from `google_complete` in
 * `apps/api/fastapi/src/auth/modern_service.py`. The API has no error code for
 * this case, so the stable text is the only way to tell it apart from the other
 * 403s (email mismatch, domain not managed by Google).
 *
 * Both sides pin the same sentence: the API test
 * `test_google_inactive_account_is_refused_with_the_pinned_detail` in
 * `apps/api/fastapi/tests/auth/test_modern_auth.py` asserts the API still sends
 * it. If the wording changes, change both in the same PR.
 */
export const NO_ACCOUNT_DETAIL =
  "No active Barrels account is available for that Google email.";

/**
 * The other API details the callback tells apart, copied from `google_complete`
 * and `consume` in `apps/api/fastapi/src/auth/modern_service.py`. Like
 * `NO_ACCOUNT_DETAIL`, each is matched by status plus its exact text. The API
 * has no error codes, so a reworded detail falls back to the generic `failed`
 * page, which is safe. The API tests pin them in
 * `apps/api/fastapi/tests/auth/test_modern_auth.py`:
 * `test_google_browser_mismatch_returns_the_pinned_detail`,
 * `test_google_spent_state_returns_the_pinned_detail`,
 * `test_google_existing_account_is_not_widened_or_linked` (domain) and
 * `test_google_identity_cannot_be_linked_to_two_users` (email mismatch).
 * The 429 "Too many sign-ups. Try again later." is pinned by
 * `test_google_signup_is_rate_limited_by_address`; it has no reason of its own and
 * shows the generic `failed` page.
 * Change both sides in the same PR.
 */
/** 400: the browser that finished Google is not the one that started it. */
export const BROWSER_MISMATCH_DETAIL = "Google sign-in browser mismatch";
/** 400: the sign-in state is unknown, expired or already used. */
export const STATE_EXPIRED_DETAIL =
  "Link expired or already used. Request a new link.";
/** 403: a custom-domain email on a Google account the domain does not manage (no `hd`). */
export const DOMAIN_DETAIL =
  "Use verified email/password; Google must manage this email domain.";
/** 403: the Google email differs from the Barrels account email. */
export const EMAIL_MISMATCH_DETAIL =
  "Google email does not match this account. Verify the current email first.";

/** The page the callback sends the browser to. The query value is a fixed enum. */
export const GOOGLE_FAILURES = [
  "no-account",
  "closed",
  "cancelled",
  "expired",
  "domain",
  "mismatch",
  "failed",
] as const;
export type GoogleSignInFailure = (typeof GOOGLE_FAILURES)[number];

/**
 * - a reason from `GoogleSignInFailure` other than `failed`: the API refused with a known cause.
 *   Expected, not reported.
 * - `refused`: the API answered another 4xx (token exchange, nonce, unverified email).
 *   Expected, not reported; shown as `failed`.
 * - `unexpected`: anything else (5xx, network, a bug). Reported to Sentry.
 */
export type GoogleCallbackOutcome =
  | Exclude<GoogleSignInFailure, "cancelled" | "failed">
  | "refused"
  | "unexpected";

function detailOf(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null || !("detail" in data)) {
    return;
  }
  return typeof data.detail === "string" ? data.detail : undefined;
}

/**
 * The refusal, whichever error carries it: `lib/modern-auth.ts` sends its calls
 * through `@barrelsgd/auth`, which throws an `AuthApiError` before the generated
 * client can make its own `ResponseError`.
 */
function refusalOf(
  error: unknown
): { detail: string | undefined; status: number } | null {
  if (isAuthApiError(error)) {
    return { detail: error.detail, status: error.status };
  }
  if (ResponseError.is(error)) {
    return { detail: detailOf(error.data), status: error.status };
  }
  return null;
}

export function classifyGoogleFailure(error: unknown): GoogleCallbackOutcome {
  const refusal = refusalOf(error);
  if (!refusal) {
    return "unexpected";
  }
  const { detail, status } = refusal;
  if (isAccountClosed(error)) {
    return "closed";
  }
  if (status === 403) {
    if (detail === NO_ACCOUNT_DETAIL) {
      return "no-account";
    }
    if (detail === DOMAIN_DETAIL) {
      return "domain";
    }
    if (detail === EMAIL_MISMATCH_DETAIL) {
      return "mismatch";
    }
  }
  if (
    status === 400 &&
    (detail === BROWSER_MISMATCH_DETAIL || detail === STATE_EXPIRED_DETAIL)
  ) {
    return "expired";
  }
  if (status >= 400 && status < 500) {
    return "refused";
  }
  return "unexpected";
}

export function failureForOutcome(
  outcome: GoogleCallbackOutcome
): GoogleSignInFailure {
  return outcome === "refused" || outcome === "unexpected" ? "failed" : outcome;
}

export function parseGoogleFailure(value: string | null): GoogleSignInFailure {
  return GOOGLE_FAILURES.find((reason) => reason === value) ?? "failed";
}
