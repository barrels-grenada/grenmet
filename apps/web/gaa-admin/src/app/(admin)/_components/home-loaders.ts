import "server-only";

import type { RegisterObservationRead } from "@barrelsgd/api-client";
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
import type { AccountChangedBody } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { accountRefusal } from "@/lib/request-guards";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/server-session";
import { getTodayUTC } from "@/lib/wxwatch/utils";
import { TGPY_STATION_ID } from "./latest-metar";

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

// `cache` dedupes per request, so the panels that read the same source share
// a single round trip to it. The CAP feed reports its own failure.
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
// The station's newest entries of every kind and state: a METAR may be typed in
// a SYNOP row, and a correction not yet accepted still hides its original. 100
// rows are about two days of hourly SYNOPs with their METARs.
const METAR_LOOKUP = 100;
const DENIED = new Set([401, 403]);

/** True for an answer that says the account may not read this. */
export function isDenied(response: { status: number } | undefined): boolean {
  return response !== undefined && DENIED.has(response.status);
}

/** An API client for the person who opened the page, shared by the panels. */
export const signedInClient = cache(async () => {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    throw new Error("Sign in to view this page");
  }
  const session = await exchangeSessionForAccessToken(sessionToken);
  return clientWith(session.access_token);
});

const NOT_CHECKED: NotSent = {
  error:
    "Nothing was sent, because your account could not be checked. Try again. If it keeps failing, sign in again in another tab first.",
};

/** Why a write did not go out, and who is signed in when that is the reason. */
export interface NotSent {
  error: string;
  signedIn?: AccountChangedBody["signed_in"];
}

/**
 * The client for a server action that puts a name on a record. `account` is the one
 * the page was opened for. The same exchange gives the token the write goes on with,
 * so nobody can sign in between this check and the write.
 */
export async function clientForAccount(
  account: string
): Promise<{ client: ReturnType<typeof clientWith> } | NotSent> {
  try {
    const sessionToken = await readSessionCookie();
    if (!sessionToken) return NOT_CHECKED;
    const session = await exchangeSessionForAccessToken(sessionToken);
    const refusal = accountRefusal(account, session.user);
    if (!refusal) return { client: clientWith(session.access_token) };
    return "signed_in" in refusal
      ? { error: refusal.detail, signedIn: refusal.signed_in }
      : { error: refusal.detail };
  } catch (error) {
    // A session that ended is no fault of the site.
    if (!(isAuthApiError(error) && error.status === 401)) {
      reportError(error, "dashboard");
    }
    return NOT_CHECKED;
  }
}

function clientWith(accessToken: string) {
  const client = createClient({
    baseURL: getAuthApiBaseUrl(),
    headers: { Authorization: `Bearer ${accessToken}` },
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, getAuthApiPrefix()),
    signal: AbortSignal.timeout(10_000),
  }));
  return client;
}

/** TGPY's newest register entries, for `pickLatestMetar`. The
 *  register needs an observe, QC or send permission. Without one the API
 *  answers 401/403: that is an expected state, shown as a notice and not
 *  reported, so it does not raise a Sentry event on every refresh. */
export const loadLatestMetar = cache(
  async (): Promise<Loaded<RegisterObservationRead[]>> => {
    try {
      const client = await signedInClient();
      const result = await eregisterListRegisterObservations({
        client,
        query: {
          limit: METAR_LOOKUP,
          station_id: TGPY_STATION_ID,
        },
        throwOnError: false,
      });
      if (isDenied(result.response)) {
        return {
          message: "Your account cannot read the observation register",
          ok: false,
        };
      }
      if (!result.data) {
        throw new Error("Observation register request failed");
      }
      return { data: result.data.observations, ok: true };
    } catch (error) {
      reportError(error, "dashboard");
      return { message: "METAR register unavailable", ok: false };
    }
  }
);
