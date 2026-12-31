/** What a photo may be; `storage/uploads.py` checks it again and has the last word. */
export const PHOTO_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];
/**
 * Below the API's 10 MB: the browser makes a photo smaller first, and the server
 * keeps the whole of it in memory, more than once, while it passes through.
 */
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
/** The most photos one answer takes. */
export const PHOTOS_MOST = 10;

export const PHOTO_TOO_LARGE =
  "This photo is too large to send (more than 2 MB).";
/** The browser could not draw the photo, so it could not make it smaller. */
export const PHOTO_NOT_SMALLER =
  "This phone could not make the photo small enough to send (2 MB at most). Try again. If that does not help, set the camera to a smaller photo size and take it again.";
/** The Worker entry gives a photo room only with a session (`photoBodyLimit`). */
export const PHOTO_NO_SESSION =
  "The photo was not sent. Your session may have ended: sign in again in a new tab, then send it again.";
export const PHOTO_EMPTY = "The photo could not be read. Take it again.";
export const PHOTO_WRONG_TYPE = "Choose a photo in JPEG, PNG or WebP.";
export const PHOTO_FAILED =
  "The photo could not be saved. Check your connection and try again.";

/** Nothing deletes a sent photo that belongs to no record. */
export const PHOTO_STAYS =
  "The photo is left out here. A copy of it stays stored.";

export const PHOTO_OTHER_PERSON =
  "Somebody else signed in on this browser after the page was opened, so the photo was not saved. Sign in again as yourself in a new tab, then send it again.";

/** The page did not say who opened it, as one from before an update. */
export const PHOTO_OUT_OF_DATE =
  "This page is out of date, so the photo was not saved. Copy your text first, then read the page again and send the photo.";

/** Names who opened the page, as the field `writer` of a form does. */
export const PHOTO_WRITER_HEADER = "x-ops-writer";

const PHOTO_ADDRESS = /^\/api\/photos\/[A-Za-z0-9-]{1,100}$/u;

/**
 * Whether a post came from this site with a session cookie. The Worker entry
 * buffers a body before any route checks who sent it, so only such a post gets
 * more room than a form. That is a filter against strangers; the route checks
 * the session itself.
 */
export function mayBeLarge(
  request: Request,
  sessionCookie = "ops_session"
): boolean {
  const [, from] = (request.headers.get("origin") ?? "").split("//");
  const names = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((pair) => pair.split("=", 1)[0]?.trim());
  return (
    request.method === "POST" &&
    from !== undefined &&
    from === request.headers.get("host") &&
    names.includes(sessionCookie)
  );
}

/** The body cap of the Worker entry for a photo, or null where another holds. */
export function photoBodyLimit(
  request: Request,
  sessionCookie?: string
): number | null {
  const { pathname } = new URL(request.url);
  return PHOTO_ADDRESS.test(pathname) && mayBeLarge(request, sessionCookie)
    ? PHOTO_MAX_BYTES
    : null;
}
