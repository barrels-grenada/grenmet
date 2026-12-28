/**
 * The pages that may ask for a fresh sign-in through `/auth/reauth`. A fixed
 * list: the form sends one of these, anything else falls back to the first.
 *
 * - `/delete-account`: only the fallback now; deleting the account, changing the
 *   email or password and the two-step changes use the inline "Confirm it's you"
 *   (#3083) and never sign anyone out.
 * - `/notifications`, `/security`, `/your-data`: staff whose session lacks the
 *   authenticator check (#2366). Ending every session makes the next sign-in ask
 *   for it.
 */
export const REAUTH_RETURN_PATHS = [
  "/delete-account",
  "/notifications",
  "/security",
  "/your-data",
] as const;

export type ReauthReturnPath = (typeof REAUTH_RETURN_PATHS)[number];

/** The form field that names the page to come back to. */
export const REAUTH_RETURN_FIELD = "returnTo";

const DEFAULT_RETURN_PATH: ReauthReturnPath = "/delete-account";

function isReauthReturnPath(value: unknown): value is ReauthReturnPath {
  return REAUTH_RETURN_PATHS.some((path) => path === value);
}

/** The page to come back to: an exact listed path, else the delete page. */
export function reauthReturnPath(value: unknown): ReauthReturnPath {
  return isReauthReturnPath(value) ? value : DEFAULT_RETURN_PATH;
}

/**
 * The privileged-MFA refusal (403) for staff with no authenticator at all. The
 * API puts this stable code at the end of its sentence; a fresh sign-in cannot
 * fix it, setting one up in Security can.
 */
export const MFA_ENROLMENT_REQUIRED_CODE = "mfa_enrolment_required";

/**
 * `/auth/reauth` could not end every session (#2365), so it sent the person
 * back to the page that asked, still signed in, with this fixed notice code.
 */
export const SIGN_OUT_FAILED_NOTICE = "sign-out-failed";

/**
 * Another account is signed in now than the one the form names (or it names none): nothing
 * was ended, and the page that asked is shown for the account signed in now.
 */
export const ACCOUNT_CHANGED_NOTICE = "account-changed";

/** The `?notice=` sentences of the pages in `REAUTH_RETURN_PATHS`. */
const REAUTH_NOTICES: Readonly<Record<string, string>> = {
  [ACCOUNT_CHANGED_NOTICE]:
    "Nobody was signed out, because another account may be signed in on this browser now. Check the name in the account menu, then try again.",
  [SIGN_OUT_FAILED_NOTICE]: "We could not sign you out everywhere. Try again.",
};

/**
 * The sentence for a page's `?notice=` value. Fixed codes only: an unknown
 * code (or `constructor`) shows nothing and is never echoed.
 */
export function reauthNotice(
  value: string | string[] | undefined
): string | undefined {
  const code = typeof value === "string" ? value : "";
  return Object.hasOwn(REAUTH_NOTICES, code) ? REAUTH_NOTICES[code] : undefined;
}
