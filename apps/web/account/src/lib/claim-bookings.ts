import type { BookingClaimOutcome } from "@barrelsgd/api-client";

/** Form field names, shared by the form and the server action. */
export const BOOKING_FIELD = "booking_id";
export const ALL_FIELD = "all_booking_id";
export const INTENT_FIELD = "intent";
export const INTENT_ALL = "all";

/** The API accepts 1 to 100 booking ids per claim, and lists up to 100 a page. */
export const MAX_CLAIM = 100;

/** The API's stable code for an unverified email address (403). */
export const EMAIL_VERIFICATION_REQUIRED_CODE = "email_verification_required";

interface ClaimResultRow {
  readonly bookingId: string;
  readonly outcome: BookingClaimOutcome;
}

export type ClaimState =
  | { readonly status: "idle" }
  | { readonly status: "done"; readonly results: readonly ClaimResultRow[] }
  | {
      readonly status: "error";
      readonly kind: "failed" | "rate_limited" | "sign_in" | "unverified";
      readonly message: string;
      /** Set with `sign_in`: the sign-in address that returns to the claim page. */
      readonly signInUrl?: string;
    };

export const CLAIM_IDLE: ClaimState = { status: "idle" };

/**
 * Plain words per outcome. A booking that is not claimable always gets this one
 * sentence: the API gives no reason and neither does this page.
 */
const OUTCOME_WORDS: Record<BookingClaimOutcome, string> = {
  claimed: "Added to My bookings.",
  already_claimed: "Already in My bookings.",
  not_claimable: "We could not add this booking to your account.",
};

export function outcomeWords(outcome: BookingClaimOutcome): string {
  return OUTCOME_WORDS[outcome];
}

export const UNVERIFIED_MESSAGE =
  "Verify your email address first. We only offer bookings made with an email address you have confirmed.";
export const RATE_LIMITED_MESSAGE =
  "Too many attempts. Wait a minute and try again.";
export const SIGN_IN_MESSAGE =
  "Your sign-in has ended. Sign in again, then claim your bookings.";
export const FAILED_MESSAGE =
  "Your bookings could not be claimed. Try again in a moment.";
export const NONE_CHOSEN_MESSAGE = "Choose at least one booking to claim.";

/** Where the claim page lives; the sign-in returns here. */
export const CLAIM_PATH = "/bookings/claim";
