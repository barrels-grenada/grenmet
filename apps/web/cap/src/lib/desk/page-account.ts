/** Names the account that a desk page was opened for, on every call from that page. */
export const PAGE_ACCOUNT_HEADER = "x-page-account";
/** Another account is signed in now than the one the page was opened for. */
export const ACCOUNT_CHANGED = "account_changed";
/** The page does not name its account: it is older than the last update of the desk. */
export const PAGE_OUT_OF_DATE = "page_out_of_date";

/** The account that opened this tab; a reload starts again. */
let account: string | null = null;

/** Called as the desk's layout renders. The first account of the tab stays. */
export function openDeskFor(id: string) {
  // The server renders for everybody.
  if (typeof window !== "undefined") account ??= id;
}

/** The account to give to every server action that changes something. */
export const pageAccount = () => account;

/**
 * The refusal of a change from a page that was opened for another account, in the
 * shape of an API error, or null when the change may go on. `signedIn` comes from the
 * same session exchange as the token that the change would use.
 */
export function pageAccountRefusal(
  named: string | null,
  signedIn: { id: string; name: string }
) {
  if (named === signedIn.id) return null;
  return named
    ? {
        data: {
          code: ACCOUNT_CHANGED,
          detail: `${signedIn.name} is signed in now, and somebody else opened this page.`,
          signed_in: signedIn.name,
        },
        status: 412,
      }
    : {
        // 422, because an older page lists the reason of a 422 under "could not be saved".
        data: {
          code: PAGE_OUT_OF_DATE,
          detail:
            "Not done: this page is older than the last update of the desk. Write down what you typed, reload the page, then try again.",
        },
        status: 422,
      };
}
