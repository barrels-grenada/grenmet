import "server-only";

import { reportError } from "@/lib/report-error";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/server-session";

/**
 * Whether to show the link to a page, when the API decides by rules the portal
 * cannot read: asks the page's own list, and a 403 means no. Any other failure
 * keeps the link, so an outage never hides the only visible way to a page; the
 * page itself then says what is wrong. The API still refuses on the page.
 */
export async function mayOpen<T>(
  path: string,
  parser: { parse: (payload: unknown) => T },
  area: string
): Promise<boolean> {
  try {
    const secret = await readSessionCookie();
    if (!secret) return false;
    const { access_token } = await exchangeSessionForAccessToken(secret);
    await authApiFetch(path, parser, {
      accessToken: access_token,
      method: "GET",
    });
    return true;
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) return false;
    reportError(error, area);
    return true;
  }
}
