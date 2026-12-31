import type { SessionUserPublic } from "@barrelsgd/auth";

/** Names the account that a page was opened for, on every call of its scripts. */
export const PAGE_ACCOUNT_HEADER = "x-page-account";
/** The status of a call refused because of it. No API route answers 412. */
export const PAGE_ACCOUNT_STATUS = 412;

const PAGE_OUT_OF_DATE =
  "Nothing was saved: this page is out of date. Copy what you typed, then reload the page.";

/**
 * Why a call from a page of another account goes no further, or null. On a shared
 * computer somebody else can sign in after the page was opened. A write must name its
 * page's account; a read that names one is compared too.
 */
export function pageAccountRefusal(
  account: string | null,
  isWrite: boolean,
  signedIn: Pick<SessionUserPublic, "email" | "full_name" | "id">
): string | null {
  if (account === signedIn.id) return null;
  if (!account) return isWrite ? PAGE_OUT_OF_DATE : null;
  const name = signedIn.full_name || signedIn.email;
  return `${isWrite ? "Nothing was saved" : "Not loaded"}: ${name} is signed in now, and somebody else opened this page. Reload the page to go on as ${name}.`;
}
