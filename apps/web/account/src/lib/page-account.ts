/** The hidden form field that names the account a page was opened for. */
export const ACCOUNT_FIELD = "account";

/** The same for a request through this app's API proxy. */
export const PAGE_ACCOUNT_HEADER = "x-page-account";

/** `code` of the proxy's 412 when the page is not of the signed-in account. */
export const ACCOUNT_CHANGED = "account_changed";

/**
 * Why a page may not act for the account that is signed in now, or null when it was
 * opened for that account. Give it the account of the very token that the action
 * uses: another person may have signed in on this browser since the page was opened.
 */
export function accountRefusal(
  pageAccount: unknown,
  signedInAccount: string,
  outcome = "Nothing was changed"
): string | null {
  if (!pageAccount) {
    return `${outcome}: this page is out of date. Reload it, then try again.`;
  }
  if (pageAccount === signedInAccount) return null;
  return `${outcome}: another account is signed in now than the one this page was opened for. Reload the page to see which one.`;
}

/** The same after a redirect: the page is then drawn again for who is signed in now. */
export const OTHER_ACCOUNT = "other-account";
export const OTHER_ACCOUNT_NOTICE =
  "Nothing was changed: the page you used was out of date or opened for another account. This page shows the account that is signed in now.";

/** The sentence of the proxy's refusal in an error of the generated client. */
export function accountChangedMessage(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const data: unknown = "data" in error ? error.data : undefined;
  if (typeof data !== "object" || data === null) return null;
  if (!("code" in data && data.code === ACCOUNT_CHANGED)) return null;
  return "detail" in data && typeof data.detail === "string"
    ? data.detail
    : null;
}

/** A change that was stopped by `accountRefusal`; its message is that sentence. */
export class PageAccountError extends Error {}
