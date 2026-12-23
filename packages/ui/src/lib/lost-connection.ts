/**
 * What a person reads when a press could not reach the server.
 *
 * React Query holds a mutation back while the browser is offline and sends it by
 * itself when the network returns, up to hours later. An app that uses mutations
 * therefore sets `networkMode: "always"` for them and calls `refuseWhenOffline`
 * before each one: the press fails at once and only a new press sends anything.
 */

/** Only for a press that was refused before the call: then it is certain. */
export const NOT_SENT =
  "No network connection. Nothing was sent. Press again when you are back online.";

/** The request left and no answer came: nobody here can know whether it arrived. */
export const NO_ANSWER =
  "The connection was lost. It may or may not have arrived. Check the list before you press again.";

export class NotSentError extends Error {
  override name = "NotSentError";

  constructor() {
    super(NOT_SENT);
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

/** `fetch` rejects with a TypeError when the network fails under way. */
export function gotNoAnswer(error: unknown): boolean {
  return error instanceof TypeError;
}

/** The words for a failed press, or null when the server did answer. */
export function lostConnectionMessage(error: unknown): string | null {
  if (error instanceof NotSentError) return NOT_SENT;
  return gotNoAnswer(error) ? NO_ANSWER : null;
}
