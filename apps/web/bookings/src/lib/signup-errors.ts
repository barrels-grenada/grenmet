// What a refused business sign-up (`POST /bookings/me/organisations`) says to the
// person, and whether the form makes a new idempotency key. Turnstile tokens are
// single-use and a refused key is released, so every refusal but a fault the
// first attempt may have survived (a timeout, a 5xx) rotates the key.

import { ResponseError } from "@barrelsgd/api-client";
import type { StudioFailure } from "@/lib/studio-errors";
import { detailText } from "@/lib/studio-errors";

const EMAIL_CODE = "email_verification_required";

export const SIGNUP_UNAVAILABLE: StudioFailure = {
  kind: "unavailable",
  message: "We could not create your business just now.",
  nextStep: "Wait a moment and press Create my business again.",
};

/** The API's own sentence when it wrote one for people, else the fallback. */
function sentence(data: unknown, fallback: string): string {
  const text = detailText(data);
  return text && !text.startsWith(EMAIL_CODE) ? text : fallback;
}

// The one 409 the person can act on; any other conflict (a retry still running)
// gets neutral words rather than a claim about their account.
const ONE_BUSINESS = /already has a business|already made a business/iu;

export function signupFailure(error: unknown): StudioFailure {
  if (!ResponseError.is(error)) {
    return SIGNUP_UNAVAILABLE;
  }
  switch (error.status) {
    case 401:
      return {
        kind: "signed_out",
        message: "Your session has ended.",
        nextStep: "Sign in again; what you typed here is kept.",
      };
    case 403:
      return detailText(error.data).startsWith(EMAIL_CODE)
        ? {
            kind: "forbidden",
            message: "Confirm your email address first.",
            nextStep:
              "Open the link we emailed you when you made your account, then press Create my business again.",
          }
        : {
            kind: "forbidden",
            message: "This account cannot create a business.",
            nextStep: "Email Barrels support and we will set it up with you.",
          };
    case 400:
      return {
        kind: "invalid",
        message: "We could not check that you are a person.",
        nextStep:
          "Wait for the check under the form to finish, then try again.",
      };
    case 404:
      return {
        kind: "not_found",
        message: "Sign-up is closed right now.",
        nextStep: "Email Barrels support and we will set your business up.",
      };
    case 409:
      return ONE_BUSINESS.test(detailText(error.data))
        ? {
            kind: "conflict",
            message: sentence(
              error.data,
              "This account already has a business."
            ),
            nextStep: "Open it from your businesses, or email Barrels support.",
          }
        : {
            kind: "conflict",
            message: "Your business is still being created.",
            nextStep:
              "Wait a moment, then open your businesses to see whether it is there.",
          };
    case 422:
      return {
        kind: "invalid",
        message: sentence(error.data, "Check the business name and try again."),
        nextStep: "Fix it and press Create my business again.",
      };
    case 429:
      return {
        kind: "conflict",
        message: "Too many businesses were started from this connection.",
        nextStep: "Try again in an hour, or email Barrels support.",
      };
    default:
      return SIGNUP_UNAVAILABLE;
  }
}
