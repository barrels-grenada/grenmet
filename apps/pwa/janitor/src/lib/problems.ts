import { reportError } from "@/lib/report-error";

// What a failed call means, in plain words. Pure, so every mapping is covered by
// a test. Errors are recognised by name, not `instanceof`: the API client exports
// ResponseError twice and the bundler drops that export (as the Printix app does).

/** Used when the server gives no usable Retry-After. */
const DEFAULT_RETRY_SECONDS = 60;
const MAX_RETRY_SECONDS = 3600;

/** Every way a call can fail, as the screens need to tell them apart. */
export type Problem =
  | { readonly kind: "rate-limited"; readonly retryAfterSeconds: number }
  | { readonly kind: "wrong-code" }
  | { readonly kind: "sign-in-expired" }
  | { readonly kind: "authenticator-needed" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "label-unknown" }
  | { readonly kind: "label-old" }
  | { readonly kind: "scan-too-old" }
  | { readonly kind: "not-on-shift" }
  | { readonly kind: "visit-open" }
  | { readonly kind: "visit-gone" }
  | { readonly kind: "photo-refused" }
  | { readonly kind: "photo-limit" }
  | { readonly kind: "photo-unavailable" }
  | { readonly kind: "photo-attached" }
  | { readonly kind: "clock-in-closed" }
  | { readonly kind: "already-clocked-in" }
  | { readonly kind: "clock-wrong" }
  | { readonly kind: "shift-gone" }
  | { readonly kind: "report-invalid" }
  | { readonly kind: "report-too-old" }
  | { readonly kind: "session-ended" }
  | { readonly kind: "no-signal" }
  | { readonly kind: "failed" };

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: Problem };

interface HttpError extends Error {
  readonly data?: unknown;
  readonly response: Response;
  readonly status: number;
}

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

/** A response that did not match the generated schema: never shown as data. */
export function invalidResponse(): Error {
  return namedError(
    "InvalidResponseError",
    "The server answered with an unexpected shape."
  );
}

/** The session ended (the refresh was refused). Screens return to sign-in. */
export function sessionEnded(): Error {
  return namedError("SessionEndedError", "The Janitor session has ended.");
}

export function isHttpError(error: unknown): error is HttpError {
  return (
    error instanceof Error &&
    error.name === "ResponseError" &&
    "status" in error &&
    typeof error.status === "number" &&
    "response" in error &&
    error.response instanceof Response
  );
}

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

/** What a refused sign-in redeem means: only the status is known. */
function redeemProblem(status: number): Problem {
  switch (status) {
    case 429:
      return { kind: "rate-limited", retryAfterSeconds: DEFAULT_RETRY_SECONDS };
    case 403:
      return { kind: "forbidden" };
    default:
      return { kind: "sign-in-expired" };
  }
}

/** The Retry-After header in seconds, bounded; a default when it is missing or odd. */
function retryAfterSeconds(response: Response): number {
  const value = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_RETRY_SECONDS;
  }
  return Math.min(value, MAX_RETRY_SECONDS);
}

/**
 * Maps any thrown value to a Problem. An unexpected error is also reported, so
 * the screen can show a plain fallback without losing the error.
 */
export function problemOf(error: unknown, area: string): Problem {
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
        return { kind: "forbidden" };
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
  area: string
): { ok: false; problem: Problem } {
  return { ok: false, problem: problemOf(error, area) };
}

/** The sentence a person reads for a problem. */
export function problemMessage(problem: Problem): string {
  switch (problem.kind) {
    case "rate-limited":
      return `Too many tries. Try again in ${problem.retryAfterSeconds} seconds.`;
    case "wrong-code":
      return "That code is wrong or has expired. Check the email and try again.";
    case "sign-in-expired":
      return "That sign-in did not finish or has expired. Try again.";
    case "authenticator-needed":
      return "Enter the 6-digit code from your authenticator app, as well as the code from the email.";
    case "forbidden":
      return "This account cannot use Janitor yet. Ask to join, and your supervisor's office decides.";
    case "label-unknown":
      return "That label was not recognised. Scan it again. If it still fails, ask your supervisor for a new label.";
    case "label-old":
      return "This is an old label or not an area label. Ask your supervisor for a new one.";
    case "scan-too-old":
      return "Check your phone's date and time, then scan again.";
    case "not-on-shift":
      return "This area is not on your shift now. Ask your supervisor if that looks wrong.";
    case "visit-open":
      return "You already have a visit open here. Mark it done in your list.";
    case "visit-gone":
      return "That visit is no longer there. Scan the label again if you still need it.";
    case "photo-refused":
      return "The photo could not be sent. Take it again.";
    case "photo-limit":
      return "A visit or report can have at most 5 photos.";
    case "photo-unavailable":
      return "Photos are not set up for your company yet. Ask your supervisor.";
    case "photo-attached":
      return "That photo is already attached.";
    case "clock-in-closed":
      return "You can clock in from 15 minutes before your shift until 30 minutes after it ends.";
    case "already-clocked-in":
      return "You are already clocked in on this shift.";
    case "clock-wrong":
      return "Check your phone's date and time, then try again.";
    case "shift-gone":
      return "Refresh and check your shift. It may have changed.";
    case "report-too-old":
      return "Check your phone's date and time, then send again.";
    case "report-invalid":
      return "The report could not be sent. Check it and try again.";
    case "session-ended":
      return "Your Janitor session has ended. Sign in again.";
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
