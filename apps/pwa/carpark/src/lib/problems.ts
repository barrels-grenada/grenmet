import { isHttpError } from "@barrelsgd/pwa-kit/lib/call-errors";
import { reportError } from "@/lib/report-error";

// What a failed call means, in plain words. Pure, so every mapping is covered by
// a test. The errors themselves come from the shared kit.

export {
  invalidResponse,
  isHttpError,
  sessionEnded,
} from "@barrelsgd/pwa-kit/lib/call-errors";

/** Used when the server gives no usable Retry-After. */
const DEFAULT_RETRY_SECONDS = 60;
const MAX_RETRY_SECONDS = 3600;
const SENTENCE_END = /[.?!]$/u;

/** Every way a call can fail, as the screens need to tell them apart. */
export type Problem =
  | { readonly kind: "rate-limited"; readonly retryAfterSeconds: number }
  | { readonly kind: "wrong-code" }
  | { readonly kind: "sign-in-expired" }
  | { readonly kind: "authenticator-needed" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "no-access" }
  | { readonly kind: "not-found" }
  | { readonly kind: "conflict"; readonly detail: string }
  | { readonly kind: "invalid" }
  | { readonly kind: "session-ended" }
  | { readonly kind: "no-signal" }
  | { readonly kind: "failed" };

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: Problem };

/** The server's own wording for a refusal, or empty. */
export function detailOf(data: unknown): string {
  if (typeof data !== "object" || data === null || !("detail" in data)) {
    return "";
  }
  return typeof data.detail === "string" ? data.detail : "";
}

function hasName(error: unknown, names: readonly string[]): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    typeof error.name === "string" &&
    names.includes(error.name)
  );
}

/** The Retry-After header in seconds, bounded; a default when it is missing or odd. */
function retryAfterSeconds(response: Response): number {
  const value = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_RETRY_SECONDS;
  }
  return Math.min(value, MAX_RETRY_SECONDS);
}

/** What a refused sign-in redeem means: only the status is known. */
function redeemProblem(status: number): Problem {
  switch (status) {
    case 429:
      return { kind: "rate-limited", retryAfterSeconds: DEFAULT_RETRY_SECONDS };
    case 403:
      return { kind: "no-access" };
    default:
      return { kind: "sign-in-expired" };
  }
}

/**
 * Maps any thrown value to a Problem. An unexpected error is also reported, so
 * the screen can show a plain fallback without losing the error.
 */
export function problemOf(
  error: unknown,
  area: string,
  context: "app" | "verify" = "app"
): Problem {
  if (isHttpError(error)) {
    switch (error.status) {
      case 400:
        // The server's own wording for a missing or wrong authenticator code
        // (`_require_totp`); the emailed code is still good, so say so.
        return detailOf(error.data).includes("Two-factor")
          ? { kind: "authenticator-needed" }
          : { kind: "wrong-code" };
      case 401:
        return { kind: "session-ended" };
      case 403:
        // At sign-in a refusal means the account has no role for this app (the
        // server does not self-enrol); elsewhere it is a refused action.
        return context === "verify"
          ? { kind: "no-access" }
          : { kind: "forbidden" };
      case 404:
        return { kind: "not-found" };
      case 409:
        return { kind: "conflict", detail: detailOf(error.data) };
      case 422:
        return { kind: "invalid" };
      case 429:
        return {
          kind: "rate-limited",
          retryAfterSeconds: retryAfterSeconds(error.response),
        };
      default:
        break;
    }
  }
  if (hasName(error, ["RedeemError"]) && "status" in (error as object)) {
    return redeemProblem((error as { status: number }).status);
  }
  if (hasName(error, ["SessionEndedError"])) {
    return { kind: "session-ended" };
  }
  if (
    error instanceof TypeError ||
    hasName(error, ["TimeoutError", "AbortError"])
  ) {
    return { kind: "no-signal" };
  }
  if (!hasName(error, ["InvalidResponseError"])) {
    reportError(error, area);
  }
  return { kind: "failed" };
}

/** Wraps a failed call as an Outcome, reporting only what is unexpected. */
export function failed(
  error: unknown,
  area: string,
  context: "app" | "verify" = "app"
): { ok: false; problem: Problem } {
  return { ok: false, problem: problemOf(error, area, context) };
}

/** The server's words often come without a full stop. */
function sentence(words: string): string {
  return SENTENCE_END.test(words) ? words : `${words}.`;
}

/** The sentence a person reads for a problem. */
export function problemMessage(problem: Problem): string {
  switch (problem.kind) {
    case "rate-limited":
      return `Too many tries. Try again in ${problem.retryAfterSeconds} seconds.`;
    case "authenticator-needed":
      return "Enter the code from your authenticator app (or a recovery code), as well as the code from the email.";
    case "wrong-code":
      return "That code is wrong or has expired. Check the email and try again.";
    case "sign-in-expired":
      return "That sign-in did not finish or has expired. Try again.";
    case "no-access":
      return "This account doesn't have access to Barrels Parking yet. Ask to join, and the business owner decides.";
    case "forbidden":
      return "Your role does not allow this. Ask the person who manages parking.";
    case "not-found":
      return "That car park or business is not available any more.";
    case "conflict":
      return problem.detail
        ? sentence(problem.detail)
        : "That was already saved by someone else. Reload to see it.";
    case "invalid":
      return "The app could not accept that entry. Check the numbers and try again.";
    case "session-ended":
      return "Your Barrels Parking session has ended. Sign in again.";
    case "no-signal":
      return "No connection. Check the signal and try again.";
    case "failed":
      return "Something went wrong. Try again.";
    default:
      return assertNever(problem);
  }
}

function assertNever(value: never): never {
  throw new Error(`unhandled problem: ${JSON.stringify(value)}`);
}
