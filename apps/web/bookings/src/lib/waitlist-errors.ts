// The app's side of waitlist failures: turns the generated client's errors into
// the package's wording. Like failureFrom, anything that is not an API answer
// (a network fault, a bug) is rethrown so it reaches error.tsx.

import { ResponseError } from "@barrelsgd/api-client";
import { codeOf, detailOf } from "@barrelsgd/bookings-web/lib/booking-errors";
import type { WaitlistFailure } from "@barrelsgd/bookings-web/lib/waitlist";
import { classifyWaitlistFailure } from "@barrelsgd/bookings-web/lib/waitlist";

export type WaitlistStep = "code-request" | "code-confirm" | "join";

export function waitlistFailureFrom(
  error: unknown,
  step: WaitlistStep
): WaitlistFailure {
  if (error instanceof ResponseError) {
    return classifyWaitlistFailure(
      error.status,
      { code: codeOf(error.data), detail: detailOf(error.data) },
      step
    );
  }
  throw error;
}
