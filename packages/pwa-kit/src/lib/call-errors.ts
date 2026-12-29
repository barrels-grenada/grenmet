// The errors a phone app's API calls end in, told apart by name, not `instanceof`:
// the generated client exports ResponseError twice and the bundler drops that export.
// What each one means to a person stays in the app (`src/lib/problems.ts`).

/** A refused HTTP call, as the generated API client throws it. */
export interface HttpError extends Error {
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
  return namedError("SessionEndedError", "The session has ended.");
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
