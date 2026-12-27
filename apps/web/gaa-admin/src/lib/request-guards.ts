import {
  capCreateEscalationMutationKey,
  eregisterValidateSynopObservationMutationKey,
} from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { getRequestOrigin } from "@barrelsgd/auth/server";
import type { AccountChangedBody } from "./page-account";
import { ACCOUNT_CHANGED, PAGE_ACCOUNT_HEADER } from "./page-account";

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

/** API paths whose writes put the account's name on a record. */
const NAMED_WRITE_PATHS = ["/api/v1/eregister/", ESCALATIONS_PATH] as const;

/** What a page that does not name its account is told to do. */
export const PAGE_OUT_OF_DATE =
  "Not done: this page is out of date. Write your values down, then reload the page.";

/** Where a register page asks for the checks, before every save and approval. */
const [{ url: REGISTER_CHECK_PATH }] =
  eregisterValidateSynopObservationMutationKey();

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
  signedIn: SessionUserPublic
): AccountChangedBody | null {
  if (account === signedIn.id) return null;
  const name = signedIn.full_name || signedIn.email;
  return {
    code: ACCOUNT_CHANGED,
    detail: `Not done: ${name} is signed in now, and somebody else opened this page.`,
    signed_in: { email: signedIn.email, name },
  };
}

/**
 * The refusal of a write from a page that was opened for another account, or null
 * when the write may go on. `pathname` is the validated upstream path. A write that
 * does not name its account is refused too: the page is older than this check.
 */
export function pageAccountRefusal(
  request: { headers: Headers; method: string },
  pathname: string,
  signedIn: SessionUserPublic
): AccountChangedBody | { detail: string } | null {
  if (
    !(
      isWriteMethod(request.method) &&
      NAMED_WRITE_PATHS.some((prefix) => pathname.startsWith(prefix))
    )
  ) {
    return null;
  }
  const account = request.headers.get(PAGE_ACCOUNT_HEADER);
  return account
    ? otherAccount(account, signedIn)
    : { detail: PAGE_OUT_OF_DATE };
}
