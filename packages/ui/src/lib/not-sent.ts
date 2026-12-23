/**
 * A press without signal.
 *
 * React Query holds a mutation back while the browser is offline and sends it by
 * itself when the network returns, up to hours later. An app that uses mutations
 * therefore sets `networkMode: "always"` for them and calls `refuseWhenOffline`
 * before each one: the press fails at once and only a new press sends anything.
 */

/** Only for a call that was refused before it left: then it is certain. */
export const NOT_SENT =
  "You are offline. This was not sent and will not be sent later. Press again when the signal is back.";

export class NotSentError extends Error {
  override name = "NotSentError";

  constructor() {
    // Short: many pages put an error's message behind their own words.
    super("You are offline.");
  }
}

/**
 * True only when React Query (`onlineManager.isOnline()`) and the browser both say
 * so. The manager alone misses a return of the network while no provider listens;
 * the browser alone can wrongly call itself offline from the start.
 */
export function isOffline(managerOnline: boolean): boolean {
  return (
    !managerOnline &&
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  );
}

/** Throws before anything is sent when there is no signal. */
export function refuseWhenOffline(managerOnline: boolean): void {
  if (isOffline(managerOnline)) throw new NotSentError();
}

/** The full words for a refused press, or null for every other failure. */
export function notSentMessage(error: unknown): string | null {
  return error instanceof NotSentError ? NOT_SENT : null;
}
