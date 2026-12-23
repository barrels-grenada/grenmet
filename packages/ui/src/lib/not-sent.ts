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
 * Throws before anything is sent when the signal went away. Pass
 * `onlineManager.isOnline()`: it follows the browser's events, so a browser that
 * wrongly calls itself offline from the start does not block every save.
 */
export function refuseWhenOffline(online: boolean): void {
  if (!online) throw new NotSentError();
}

/** The full words for a refused press, or null for every other failure. */
export function notSentMessage(error: unknown): string | null {
  return error instanceof NotSentError ? NOT_SENT : null;
}
