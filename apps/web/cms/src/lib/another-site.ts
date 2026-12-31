const EDITOR_PAGE = /^\/admin(?:[/?]|$)/u;

export function isEditorPage(path: string): boolean {
  return EDITOR_PAGE.test(path);
}

/**
 * A request that another site made with the editor's session. A person who opens a page
 * from elsewhere is not one: a browser marks the way back from Google's sign-in, or a
 * link in an email, as `cross-site` too. Such a page load is a GET without an Origin;
 * a form that another site posts here always carries one.
 *
 * This file imports nothing: the Payload config loads it, and the migrations run that
 * config in plain Node, where a module marked `server-only` throws.
 */
export function isFromAnotherSite(
  headers: Headers,
  ownOrigin: string,
  path: string
): boolean {
  const origin = headers.get("origin");
  if (origin) return origin !== ownOrigin;
  const opensPage =
    isEditorPage(path) &&
    headers.get("sec-fetch-mode") === "navigate" &&
    headers.get("sec-fetch-dest") === "document";
  return headers.get("sec-fetch-site") === "cross-site" && !opensPage;
}
