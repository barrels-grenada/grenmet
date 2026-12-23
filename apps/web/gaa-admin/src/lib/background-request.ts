/**
 * Requests nobody is looking at, so they do not count as activity for the session's
 * idle timeout (#2915). The list is the server's own: the browser cannot add to it.
 * A caller may also send `x-background-request: 1`; that can only shorten a session,
 * because the server then leaves the idle clock where it was.
 */
const BACKGROUND_HEADER = "x-background-request";
/** Sent with a read that a timer makes and nobody asked for. */
export const BACKGROUND_READ = { [BACKGROUND_HEADER]: "1" } as const;

const TRAILING_SLASH = /\/$/u;
const BACKGROUND_PATHS = [
  "/api/v1/notifications/unread-count",
  // The bus board refreshes itself every 30 seconds (#2894).
  "/api/v1/transport/admin/runs",
];

export function isBackgroundRequest(request: {
  headers: Headers;
  method: string;
  nextUrl: { pathname: string };
}): boolean {
  if (request.headers.get(BACKGROUND_HEADER) === "1") return true;
  return (
    request.method === "GET" &&
    BACKGROUND_PATHS.includes(
      request.nextUrl.pathname.replace(TRAILING_SLASH, "")
    )
  );
}

/**
 * Set by `LiveRefresh` for the moment its timer re-renders the page, so that render's
 * session exchange is not counted as activity (#2915). `max-age` is a backstop.
 */
export const BACKGROUND_REFRESH_COOKIE = "bg_refresh";
export const BACKGROUND_REFRESH_MAX_AGE_SECONDS = 10;
