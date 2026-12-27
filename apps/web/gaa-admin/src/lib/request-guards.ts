import {
  eregisterValidateSynopObservationMutationKey,
  hrGetTimesheetPrefillQueryKey,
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

/** API paths whose writes put the account's name on a record. */
const NAMED_WRITE_PATHS = ["/api/v1/eregister/", "/api/v1/hr/"] as const;

/** Where a register page asks for the checks, before every save and approval. */
const [{ url: REGISTER_CHECK_PATH }] =
  eregisterValidateSynopObservationMutationKey();

/** The read that puts a person's own shifts into the sheet on the page. */
const [{ url: OWN_SHIFTS_PATH }] = hrGetTimesheetPrefillQueryKey({
  query: { period: "" },
});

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

/**
 * The refusal of a write from a page that was opened for another account, or null
 * when the write may go on. `pathname` is the validated upstream path. Under
 * `NAMED_WRITE_PATHS` a write must name its account: a page that does not is older
 * than this check. Of the reads only `OWN_SHIFTS_PATH` is compared.
 */
export function pageAccountRefusal(
  request: { headers: Headers; method: string },
  pathname: string,
  signedIn: SessionUserPublic
): AccountChangedBody | { detail: string } | null {
  const account = request.headers.get(PAGE_ACCOUNT_HEADER);
  if (
    !(
      isWriteMethod(request.method) ||
      (account && pathname === OWN_SHIFTS_PATH)
    )
  ) {
    return null;
  }
  if (!account) {
    if (!NAMED_WRITE_PATHS.some((prefix) => pathname.startsWith(prefix))) {
      return null;
    }
    return {
      detail:
        "Not done: this page is out of date. Write your values down, then reload the page.",
    };
  }
  if (account === signedIn.id) return null;
  const name = signedIn.full_name || signedIn.email;
  return {
    code: ACCOUNT_CHANGED,
    detail: `Not done: ${name} is signed in now, and somebody else opened this page.`,
    signed_in: { email: signedIn.email, name },
  };
}
