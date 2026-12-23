import { z } from "zod";

/** FastAPI mailing list and push list that carry published CAP alerts. */
export const ALERTS_LIST_KEY = "gms-alerts";

export const alertEmailSchema = z.object({
  email: z.email("Please enter a valid email address."),
  turnstileToken: z.string().max(2048).optional(),
});

export function parseAlertEmail(input: unknown) {
  return alertEmailSchema.safeParse(input);
}

const base64Url = z.string().min(8).max(255);

/** The parts of a browser PushSubscription that the server stores. */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({ p256dh: base64Url, auth: base64Url }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.url().max(2048),
});

/** Warning emails and the GMS Weather Brief share a result URL with no list key. */
export const SIGNUP_RESULTS = {
  confirmed: "Your email subscription is confirmed.",
  unsubscribed: "You have unsubscribed from this mailing list.",
  expired:
    "This confirmation link has expired. Return to the page where you signed up to get a new link.",
  invalid: "This link is invalid. Check the link in your email.",
} as const;

export type SignupResult = keyof typeof SIGNUP_RESULTS;

export function isSignupResult(value: string | null): value is SignupResult {
  return value !== null && Object.hasOwn(SIGNUP_RESULTS, value);
}
