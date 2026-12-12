/** What the approval page shows. Fixed wording; the API's detail text is never shown. */
export type StepUpStage =
  | { step: "loading" }
  | { step: "missing" }
  | { step: "sign-in" }
  | { step: "ready"; appLabel: string; action: string | null }
  | { step: "working"; appLabel: string; action: string | null }
  | { step: "failed"; message: string }
  | { step: "done"; returnUrl: string };

export const MISSING_TEXT =
  "This page needs the approval link from the admin console. Start again from there.";
export const FAILED_TEXT =
  "The passkey did not work, or the request has ended. Start again from the admin console.";
export const SIGN_IN_TEXT =
  "Sign in here with the same account, then start again from the admin console.";

/** The request id in `#request=<id>`; never in the query, so no server or Referer sees it. */
const ID_MIN = 32;
const ID_MAX = 256;

export function readRequestId(hash: string): string | null {
  const value = new URLSearchParams(
    hash.startsWith("#") ? hash.slice(1) : hash
  ).get("request");
  return value && value.length >= ID_MIN && value.length <= ID_MAX
    ? value
    : null;
}
