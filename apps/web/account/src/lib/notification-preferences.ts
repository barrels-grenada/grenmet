import { notSentMessage } from "@barrelsgd/ui/lib/not-sent";
import { accountChangedMessage } from "./page-account";

/** The two ways a notification reaches a person. */
export type PreferenceChannel = "bell_enabled" | "email_enabled";

const FALLBACK = "Your choice could not be saved. Try again.";

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status: unknown = "status" in error ? error.status : undefined;
  return typeof status === "number" ? status : undefined;
}

/**
 * What the person reads when a switch could not be saved. The generated client
 * throws a ResponseError with `status`; the API's own wording is never shown,
 * so nothing it echoes (a notification key) reaches the page.
 */
export function preferenceErrorMessage(error: unknown): string {
  const status = statusOf(error);
  if (status === 401) {
    return "Your sign-in has ended. Sign in again to change your notifications.";
  }
  if (status === 403) {
    return "Sign in again with your authenticator to change your notifications.";
  }
  if (status === 400) {
    return "That notification cannot be turned off.";
  }
  if (status === 429) {
    return "Too many changes. Wait a minute and try again.";
  }
  return accountChangedMessage(error) ?? notSentMessage(error) ?? FALLBACK;
}

/** Refusals the person can act on are not reported; anything else is. */
export function shouldReportPreferenceError(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500;
}
