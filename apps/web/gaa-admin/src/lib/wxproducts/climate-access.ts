import "server-only";

import { authoredProductsSchema } from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/server-session";

/**
 * Whether this person may open the Climate Bulletin desk. The API decides by
 * grade, and there is no key to read, so this asks the desk's own list: a 403
 * means no. Any other failure keeps the link, so an outage never hides the only
 * visible way to the page; the desk itself then says what is wrong.
 */
export async function canOpenClimateBulletin(): Promise<boolean> {
  try {
    const secret = await readSessionCookie();
    if (!secret) return false;
    const { access_token } = await exchangeSessionForAccessToken(secret);
    await authApiFetch(
      "/wxproducts/products?kind=climate-bulletin&limit=1",
      authoredProductsSchema,
      { accessToken: access_token, method: "GET" }
    );
    return true;
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) return false;
    reportError(error, "climate-bulletin-access");
    return true;
  }
}
