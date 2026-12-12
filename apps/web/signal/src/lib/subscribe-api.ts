import { ResponseError, subscriptionsSubscribe } from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";

/** FastAPI mailing list that Signal subscribers join. */
const SIGNAL_LIST_KEY = "signal";

export type SubscribeResult = { ok: true } | { ok: false; message: string };

/**
 * Posts the sign-up straight from the browser to FastAPI at the API origin
 * chosen when the site was built. FastAPI owns storage, double opt-in,
 * suppression, the Turnstile check and rate limits, and answers the same for
 * every address.
 *
 * Refusals the reader can act on come back as `{ ok: false }` with a message.
 * Any other API failure is reported before the fallback message is returned.
 * Network failures are thrown to the caller.
 */
export async function submitSubscription({
  apiUrl,
  email,
  turnstileToken,
}: {
  apiUrl: string;
  email: string;
  turnstileToken?: string;
}): Promise<SubscribeResult> {
  try {
    await subscriptionsSubscribe({
      baseURL: apiUrl,
      body: {
        list_key: SIGNAL_LIST_KEY,
        email,
        turnstile_token: turnstileToken,
      },
    }).unwrap();
    return { ok: true };
  } catch (error) {
    if (!(error instanceof ResponseError)) {
      throw error;
    }
    if (error.status === 429) {
      return {
        ok: false,
        message: "Too many attempts. Please try again in a minute.",
      };
    }
    if (error.status === 400) {
      return { ok: false, message: "Verification failed. Please try again." };
    }
    if (error.status === 422) {
      return { ok: false, message: "Please enter a valid email address." };
    }
    reportError(error, "signal-subscribe-api");
    return { ok: false, message: "Something went wrong. Please try again." };
  }
}
