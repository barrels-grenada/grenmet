/** The field in which a form names the account that its page was opened for. */
export const PAGE_ACCOUNT_FIELD = "page_account";

const NOT_DONE = "Not done: ";
const OUT_OF_DATE = `${NOT_DONE}this page is out of date. Write down what you typed, reload the page, then try again.`;

/**
 * Why a change from this form may not go on, or null when it may. `signedIn` comes
 * from the same session exchange as the token that the change would use.
 */
export function pageAccountRefusal(
  data: FormData,
  signedIn: { email: string; name: string | null; userId: string }
): string | null {
  const account = data.get(PAGE_ACCOUNT_FIELD);
  if (account === signedIn.userId) {
    return null;
  }
  if (!account) {
    return OUT_OF_DATE;
  }
  const name = signedIn.name ?? signedIn.email;
  return `${NOT_DONE}${name} is signed in now, and somebody else opened this page. Not ${name}? Keep this page open and tell ${name}. Sign out in a new tab, sign in as yourself, then try again here. Are you ${name}? Reload this page before you go on.`;
}

/** Whether an answer is such a refusal: what was typed then stays in the form. */
export function isPageRefusal(state: {
  message: string;
  status: string;
}): boolean {
  return state.status === "error" && state.message.startsWith(NOT_DONE);
}
