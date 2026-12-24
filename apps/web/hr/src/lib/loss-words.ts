// Apart from keep-on-loss.ts, which only the browser may load: actions use these too.

/**
 * Nobody can tell whether it was stored. Sending again is safe: the API keeps the
 * form's id for 24 hours, and refuses leave on dates that a request already holds.
 */
export const NO_ANSWER =
  "We did not get an answer, so this may have been sent. Check your connection and send it again today: it is stored only once.";
/** A lost session looks the same to the page as a lost connection. */
export const STILL_SIGNED_IN =
  "If that fails too, open HR in a new tab, sign in if it asks, and send again here.";
export const OLDER_PAGE =
  "HR was updated while this page was open, so nothing was sent. Copy what you typed, then reload the page.";
