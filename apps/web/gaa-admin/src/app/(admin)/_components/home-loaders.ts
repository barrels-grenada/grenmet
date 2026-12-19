import "server-only";

import {
  createClient,
  eregisterListRegisterObservations,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { loadDashboard } from "@/components/hr/dashboard/load-dashboard";
import { getImagesByDateAndSynoptic } from "@/db/wxwatch/queries";
import { getAuthApiBaseUrl, getAuthApiPrefix } from "@/lib/auth-config";
import type { CapPublicAlertList } from "@/lib/cap-api";
import { getLatestActiveAlerts } from "@/lib/cap-api";
import { reportError } from "@/lib/report-error";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";
import { getTodayUTC } from "@/lib/wxwatch/utils";

/** Every home panel loads independently: one dead source degrades to a notice
 *  in its own card instead of taking the operations dashboard down. */
export type Loaded<T> = { data: T; ok: true } | { message: string; ok: false };

async function attempt<T>(
  load: () => Promise<T>,
  message: string
): Promise<Loaded<T>> {
  try {
    return { data: await load(), ok: true };
  } catch (error) {
    reportError(error, "dashboard");
    return { message, ok: false };
  }
}

// `cache` dedupes per request, so the status strip and the panel below it share
// a single round trip to each source. The CAP feed reports its own failure.
export const loadAlerts = cache(
  async (): Promise<Loaded<CapPublicAlertList>> => {
    const feed = await getLatestActiveAlerts();
    return feed.status === "ok"
      ? { data: feed.value, ok: true }
      : { message: "CAP feed unavailable", ok: false };
  }
);

export const loadImagery = cache(() =>
  attempt(
    () => getImagesByDateAndSynoptic(getTodayUTC()),
    "WxWatch database unavailable"
  )
);

export const loadHr = cache(() =>
  attempt(() => loadDashboard(), "HR records unavailable")
);

const API_PREFIX = /\/api\/v1(?=\/|$)/u;
const METAR_LOOKUP = 12;

/** The newest accepted METAR for TGPY from the observation register. The
 *  register needs an observe, QC or send permission, so a user without one
 *  sees the card's notice rather than an error page. */
export const loadLatestMetar = cache(() =>
  attempt(async () => {
    const sessionToken = await readSessionCookie();
    if (!sessionToken) {
      throw new Error("Sign in to view observations");
    }
    const session = await exchangeSessionForAccessToken(sessionToken);
    const client = createClient({
      baseURL: getAuthApiBaseUrl(),
      headers: { Authorization: `Bearer ${session.access_token}` },
      options: { cache: "no-store" },
    });
    client.interceptors.request.use((request) => ({
      ...request,
      url: request.url.replace(API_PREFIX, getAuthApiPrefix()),
      signal: AbortSignal.timeout(10_000),
    }));
    const list = await eregisterListRegisterObservations({
      client,
      query: { kind: "METAR", limit: METAR_LOOKUP, state: "accepted" },
    }).unwrap();
    return list.observations;
  }, "METAR register unavailable")
);
