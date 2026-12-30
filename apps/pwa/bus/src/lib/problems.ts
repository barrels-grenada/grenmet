import { reportError } from "@/lib/report-error";

// What a failed call means, in plain words. Pure, so every mapping can be
// tested. Errors are recognised by name, not `instanceof`: the API client
// exports ResponseError twice and the bundler drops that export (as in Janitor).

const DEFAULT_RETRY_SECONDS = 60;
const MAX_RETRY_SECONDS = 3600;

export type Problem =
  | { readonly kind: "rate-limited"; readonly retryAfterSeconds: number }
  | { readonly kind: "sign-in-expired" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not-found" }
  | { readonly kind: "conflict" }
  | { readonly kind: "invalid" }
  | { readonly kind: "session-ended" }
  | { readonly kind: "no-signal" }
  | { readonly kind: "failed" };

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: Problem };

interface HttpError extends Error {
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
  return namedError("SessionEndedError", "The Bus session has ended.");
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

function hasName(error: unknown, names: readonly string[]): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    typeof error.name === "string" &&
    names.includes(error.name)
  );
}

function retryAfterSeconds(response: Response): number {
  const value = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
  return Number.isFinite(value) && value > 0
    ? Math.min(value, MAX_RETRY_SECONDS)
    : DEFAULT_RETRY_SECONDS;
}

function httpProblem(error: HttpError): Problem | null {
  switch (error.status) {
    case 400:
    case 422:
      return { kind: "invalid" };
    case 401:
      return { kind: "session-ended" };
    case 403:
      return { kind: "forbidden" };
    case 404:
      return { kind: "not-found" };
    case 409:
      return { kind: "conflict" };
    case 429:
      return {
        kind: "rate-limited",
        retryAfterSeconds: retryAfterSeconds(error.response),
      };
    default:
      return null;
  }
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

/** Maps any thrown value to a Problem; an unexpected error is also reported. */
export function problemOf(error: unknown, area: string): Problem {
  const known = isHttpError(error) ? httpProblem(error) : null;
  if (known) {
    return known;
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

export function failed(
  error: unknown,
  area: string
): { ok: false; problem: Problem } {
  return { ok: false, problem: problemOf(error, area) };
}

/** The sentence a person reads for a problem at sign-in or on opening. */
export function problemMessage(problem: Problem): string {
  switch (problem.kind) {
    case "rate-limited":
      return `Too many tries. Try again in ${problem.retryAfterSeconds} seconds.`;
    case "sign-in-expired":
      return "That sign-in did not finish or has expired. Try again.";
    case "forbidden":
      return "This account cannot use Bus yet. Ask to join, and an administrator decides.";
    case "session-ended":
      return "You have been signed out. Sign in again.";
    case "no-signal":
      return "No connection. Check the signal and try again.";
    default:
      return "Something went wrong. Try again.";
  }
}
