/**
 * Requests nobody is looking at, so they do not count as activity for the session's
 * idle timeout (#2915). A caller says so itself: that can only shorten a session,
 * because the server then leaves the idle clock where it was.
 */
const BACKGROUND_HEADER = "x-background-request";
/** Sent with a read that a timer makes and nobody asked for. */
export const BACKGROUND_READ = { [BACKGROUND_HEADER]: "1" } as const;

export const isBackgroundRequest = (headers: Headers) =>
  headers.get(BACKGROUND_HEADER) === "1";

/**
 * Set by `LiveRefresh` for the moment its timer re-renders the page, so that render's
 * session exchange is not counted as activity (#2915). `max-age` is a backstop.
 */
export const BACKGROUND_REFRESH_COOKIE = "bg_refresh";
export const BACKGROUND_REFRESH_MAX_AGE_SECONDS = 10;
