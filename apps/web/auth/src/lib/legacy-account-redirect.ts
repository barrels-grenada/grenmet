import { NextResponse } from "next/server";
import type {
  AccountOrganisationPath,
  AccountPagePath,
} from "@/lib/account-links";
import { accountPageUrl } from "@/lib/account-links";

/**
 * A 308 from an old auth account path to its account page (ADR-0057). If the
 * account host is unknown, answer 503 with no redirect: browsers cache a 308,
 * so a wrong target would stick. The host and path are fixed (an organisation
 * path only after its ids passed `isOrganisationPathId`); only the query string
 * of the request is carried over.
 */
export function legacyAccountRedirect(
  path: AccountPagePath | AccountOrganisationPath,
  requestUrl: string
): NextResponse {
  const target = accountPageUrl(path);
  if (!target) {
    return new NextResponse(
      "This page has moved to the account app, which is not available right now.",
      {
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
        },
        status: 503,
      }
    );
  }
  // The query string is carried over (a bookmark's `?view=` still means
  // something); the host and path stay the fixed target.
  const location = new URL(target);
  location.search = new URL(requestUrl).search;
  return NextResponse.redirect(location, 308);
}
