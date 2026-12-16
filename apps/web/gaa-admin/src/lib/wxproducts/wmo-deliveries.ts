import "server-only";

import { wmoDeliveriesSchema } from "@barrelsgd/api-client";
import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getSessionCookieName,
} from "@/lib/auth-config";
import { readSessionCookie } from "@/lib/server-session";

export const STATION_ID = "78958";
export const DAYS = 30;

/**
 * Daily WMO delivery figures from FastAPI (`GET /eregister/wmo-deliveries`),
 * called with the signed-in session cookie like the other register reads.
 * A 403 can be a missing key or a fresh-login or two-step requirement, so it gets
 * the same generic message as the imported-observations read.
 */
export async function loadWmoDeliveries() {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to view WMO deliveries.");
  const query = new URLSearchParams({
    days: String(DAYS),
    station_id: STATION_ID,
  });
  const response = await fetch(
    new URL(
      `${getAuthApiPrefix()}/eregister/wmo-deliveries?${query}`,
      getAuthApiBaseUrl()
    ),
    {
      headers: {
        Cookie: `${getSessionCookieName()}=${encodeURIComponent(secret)}`,
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (response.status === 401)
    throw new Error("Sign in again to view WMO deliveries.");
  if (response.status === 403)
    throw new Error("Your account cannot view WMO deliveries.");
  if (!response.ok)
    throw new Error("WMO deliveries are unavailable. Try again later.");
  return wmoDeliveriesSchema.parse(await response.json());
}
