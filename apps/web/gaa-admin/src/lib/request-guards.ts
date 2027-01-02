import {
  capCreateEscalationMutationKey,
  eregisterValidateSynopObservationMutationKey,
  notificationsGetNotificationPreferencesQueryKey,
  transportListRunBoardQueryKey,
} from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { getRequestOrigin } from "@barrelsgd/auth/server";
import type { AccountChangedBody } from "./page-account";
import {
  ACCOUNT_CHANGED,
  PAGE_ACCOUNT_HEADER,
  PAGE_ACCOUNT_STATUS,
} from "./page-account";

/**
 * Cookies are SameSite=Lax and host-only, but other *.barrels.gd hosts are the
 * same site, so a change must come from this host's own pages. A missing Origin
 * is refused too: browsers send it on every cross-origin and form POST.
 * Same rule as the CAP desk proxy (`apps/web/cap/src/lib/desk/request-guards.ts`).
 */
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  return origin !== null && origin === getRequestOrigin(headers);
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True for methods that change data and so need the same-origin check. */
export function isWriteMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

/** Where a forecaster asks for a warning from an alert. */
const [{ url: ESCALATIONS_PATH }] = capCreateEscalationMutationKey();

/** The switches of the person's own notifications. */
const [{ url: OWN_NOTIFICATIONS_PATH }] =
  notificationsGetNotificationPreferencesQueryKey();

/** The Bus board, which refreshes itself while nobody touches the page. */
const [{ url: RUN_BOARD_PATH }] = transportListRunBoardQueryKey();

/** API paths whose writes put the account's name on a record, or change its own settings. */
const NAMED_WRITE_PATHS = [
  "/api/v1/aviationmet/",
  "/api/v1/eregister/",
  "/api/v1/hr/",
  ESCALATIONS_PATH,
  OWN_NOTIFICATIONS_PATH,
  "/api/v1/push/me/",
] as const;

/** What a page that does not name its account is told to do. */
export const PAGE_OUT_OF_DATE =
  "Not done: this page is out of date. Write your values down, then reload the page.";

/** An older TAF page shows the reason of a 409, not of a 412. A warning page asks to reload. */
const OLD_PAGES_READ_409 = "/api/v1/aviationmet/";

/** The status of a refusal of `pageAccountRefusal`. */
export const refusalStatus = (
  refusal: AccountChangedBody | { detail: string },
  pathname: string
) =>
  !("code" in refusal) && pathname.startsWith(OLD_PAGES_READ_409)
    ? 409
    : PAGE_ACCOUNT_STATUS;

/** Where a register page asks for the checks, before every save and approval. */
const [{ url: REGISTER_CHECK_PATH }] =
  eregisterValidateSynopObservationMutationKey();

/**
 * Reads that fill a form or show a person's own record: HR, with the profile, the
 * address and the timesheet, the history of a record, which shows each reader what their
 * role allows, the notification switches, and the Bus board. All others go on, such as the bell, the
 * register and the question who is signed in.
 */
const isOwnRead = (pathname: string) =>
  pathname.startsWith("/api/v1/hr/") ||
  pathname.startsWith("/api/v1/audit/") ||
  pathname === OWN_NOTIFICATIONS_PATH ||
  pathname === RUN_BOARD_PATH;

/** Whether `OLD_REGISTER_PAGE` answers this request, in place of a refusal. */
export function isOldRegisterCheck(
  request: { headers: Headers; method: string },
  pathname: string
): boolean {
  return (
    request.method === "POST" &&
    pathname === REGISTER_CHECK_PATH &&
    !request.headers.get(PAGE_ACCOUNT_HEADER)
  );
}

/** What tells a page of `account` that somebody else is signed in, or null. */
export function otherAccount(
  account: string,
  signedIn: SessionUserPublic,
  isWrite = true
): AccountChangedBody | null {
  if (account === signedIn.id) return null;
  const name = signedIn.full_name || signedIn.email;
  return {
    code: ACCOUNT_CHANGED,
    detail: isWrite
      ? `Not done: ${name} is signed in now, and somebody else opened this page.`
      : `Not loaded: ${name} is signed in now, and somebody else opened this page. Reload the page to go on as ${name}.`,
    signed_in: { email: signedIn.email, name },
  };
}

/**
 * The refusal of a call from a page that was opened for another account, or null
 * when it may go on. `pathname` is the validated upstream path. Under
 * `NAMED_WRITE_PATHS` a write must name its account: a page that does not is older
 * than this check. Of the reads, `isOwnRead` says which are compared, when they
 * name an account.
 */
export function pageAccountRefusal(
  request: { headers: Headers; method: string },
  pathname: string,
  signedIn: SessionUserPublic
): AccountChangedBody | { detail: string } | null {
  const account = request.headers.get(PAGE_ACCOUNT_HEADER);
  const isWrite = isWriteMethod(request.method);
  if (!(isWrite || (account && isOwnRead(pathname)))) return null;
  if (!account) {
    return NAMED_WRITE_PATHS.some((prefix) => pathname.startsWith(prefix))
      ? { detail: PAGE_OUT_OF_DATE }
      : null;
  }
  return otherAccount(account, signedIn, isWrite);
}

/** The refusal of a write from a page that `account` opened; null when it is signed in. */
export function accountRefusal(
  account: string | null,
  signedIn: SessionUserPublic
): AccountChangedBody | { detail: string } | null {
  return account
    ? otherAccount(account, signedIn)
    : { detail: PAGE_OUT_OF_DATE };
}
