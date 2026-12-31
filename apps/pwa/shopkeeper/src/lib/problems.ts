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
  | { readonly kind: "no-access" }
  | { readonly kind: "not-found" }
  | { readonly kind: "refused" }
  | { readonly kind: "conflict" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "no-unit" }
  | { readonly kind: "catalogue-missing" }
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
  return namedError("SessionEndedError", "The Shop Keeper session has ended.");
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

/** The problem for an error the app raises itself (a refused redeem, an ended session). */
function namedProblem(error: unknown): Problem | null {
  if (hasName(error, ["RedeemError"]) && "status" in (error as object)) {
    return redeemProblem((error as { status: number }).status);
  }
  return hasName(error, ["SessionEndedError"])
    ? { kind: "session-ended" }
    : null;
}

/**
 * Maps any thrown value to a Problem. An unexpected error is also reported, so
 * the screen can show a plain fallback without losing the error.
 */
export function problemOf(
  error: unknown,
  area: string,
  context: "sign-in" | "verify" | "till" = "sign-in"
): Problem {
  if (isHttpError(error)) {
    switch (error.status) {
      case 400:
        if (context === "till") {
          return { kind: "refused" };
        }
        // The server's own wording for a missing or wrong authenticator code
        // (`_require_totp`); the emailed code is still good, so say so.
        return detailOf(error.data).includes("Two-factor")
          ? { kind: "authenticator-needed" }
          : { kind: "wrong-code" };
      case 409:
        return { kind: "conflict" };
      case 422:
        return { kind: "refused" };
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
      case 429:
        return {
          kind: "rate-limited",
          retryAfterSeconds: retryAfterSeconds(error.response),
        };
      default:
        break;
    }
    if (error.status >= 500 && context === "till") {
      return { kind: "unavailable" };
    }
  }
  const named = namedProblem(error);
  if (named) {
    return named;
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
  context: "sign-in" | "verify" | "till" = "sign-in"
): { ok: false; problem: Problem } {
  return { ok: false, problem: problemOf(error, area, context) };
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
      return "This account doesn't have access to Shop Keeper yet. Ask to join, and the business owner decides.";
    case "forbidden":
      return "Your role does not allow this. Ask the business owner.";
    case "not-found":
      return "That business or list is not available.";
    case "refused":
      return "The service refused this. Check the amounts and try again.";
    case "conflict":
      return "This sale was already changed. Open Today to see where it stands.";
    case "unavailable":
      return "Something went wrong. Try again.";
    case "no-unit":
      return "This product has no unit set up, so it cannot be sold here. Ask the owner.";
    case "catalogue-missing":
      return "Products have not loaded yet, so this sale was not sent. Go back, wait for the products, then try again.";
    case "session-ended":
      return "Your Shop Keeper session has ended. Sign in again.";
    case "no-signal":
      return "No connection. Check the signal and try again.";
    case "failed":
      return "Something went wrong. Try again.";
    default:
      return assertNever(problem);
  }
}

/** Like problemMessage, but a conflict is about a void here, not about a sale being edited. */
export function voidProblemMessage(problem: Problem): string {
  if (problem.kind === "conflict") {
    return "The server refused this void: the sale may already be voided. Check the receipt.";
  }
  return problemMessage(problem);
}

function assertNever(value: never): never {
  throw new Error(`unhandled problem: ${JSON.stringify(value)}`);
}
