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

/** A change that was stopped by `accountRefusal`; its message is that sentence. */
export class PageAccountError extends Error {}
