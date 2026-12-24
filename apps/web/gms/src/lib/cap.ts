import "server-only";
import type { CapAlertPublicView } from "@barrelsgd/api-client";
import {
  capAlertListPublicViewSchema,
  capAlertPublicViewSchema,
  publicWarningsSchema,
} from "@barrelsgd/api-client";
import { captureException } from "@sentry/nextjs";
import { cache } from "react";
import type { AlertsResult } from "@/lib/cap-alerts";
import { nextWarningChange } from "@/lib/cap-alerts";
import { env } from "@/lib/env";
import { ONE_WARNING, sharedRead } from "@/lib/shared-read";

// The pure helpers moved to cap-alerts.ts so Client Components can use them
// without bundling this server-only fetching module.
export type {
  AlertsResult,
  CapSeverity,
  CapStatus,
  HazardGroup,
  PublicAlert,
} from "@/lib/cap-alerts";
export {
  alertsLevel,
  alertsSummary,
  exerciseStatuses,
  severityLevel,
} from "@/lib/cap-alerts";

const WARNING_FETCH_TIMEOUT_MS = 5000;

const isRead = ({ status }: { status: string }) => status === "ok";

/**
 * The public message is deliberately unchanged, but the failure is reported:
 * a warning feed that goes down must raise an alert, not merely inform whoever
 * happens to be looking at the site.
 */
function reportUnavailable(error: unknown): AlertsResult {
  captureException(error, { tags: { area: "cap-public-warnings" } });
  return { status: "unavailable" };
}

/**
 * Reads the currently active public warnings.
 *
 * Returns `unavailable` rather than an empty list when the service cannot be
 * reached: on a public warning site an outage must not be presented as an
 * all-clear.
 *
 * Visitors of the same few seconds share one answer (`sharedRead`): a good one only,
 * and no longer than until the next warning starts or ends. React `cache` gives one
 * render the same answer everywhere.
 */
export const fetchActiveAlerts = cache(
  (): Promise<AlertsResult> =>
    sharedRead("cap:warnings", readActiveAlerts, {
      changesAt: nextWarningChange,
      isGood: isRead,
    })
);

async function readActiveAlerts(): Promise<AlertsResult> {
  try {
    // Never in Next's own cache: it would keep an answer longer than `sharedRead`, and
    // the page could be stored at build time. The API judges validity by its clock.
    const response = await fetch(`${env.CAP_API_URL}/api/cap/warnings`, {
      cache: "no-store",
      // A hung service is worse than a refused connection: without a deadline
      // the render waits on it indefinitely and the page never resolves.
      signal: AbortSignal.timeout(WARNING_FETCH_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      return reportUnavailable(
        new Error(`CAP warnings responded ${response.status}`)
      );
    }
    const body = publicWarningsSchema.parse(await response.json());
    return {
      activeCount: body.activeCount,
      groups: body.groups,
      later: body.later,
      status: "ok",
    };
  } catch (error) {
    return reportUnavailable(error);
  }
}

export type PublicAlertResult =
  | { status: "ok"; alert: CapAlertPublicView }
  | { status: "not-found" }
  | { status: "unavailable" };

/**
 * One published public warning by CAP identifier, including what to expect,
 * what to do, onset and certainty — the fields the `/warnings` summary omits.
 * Shared for the same seconds as `fetchActiveAlerts`; "not found" for two, so a
 * new warning opens almost at once. A 404 is "not found", not an outage.
 */
export const fetchPublicAlert = cache(
  (identifier: string): Promise<PublicAlertResult> =>
    sharedRead(
      `${ONE_WARNING}${identifier}`,
      () => readPublicAlert(identifier),
      {
        isGood: isRead,
      }
    )
);

async function readPublicAlert(identifier: string): Promise<PublicAlertResult> {
  try {
    const response = await fetch(
      `${env.CAP_API_URL}/api/cap/alerts/${encodeURIComponent(identifier)}`,
      {
        cache: "no-store",
        signal: AbortSignal.timeout(WARNING_FETCH_TIMEOUT_MS),
      }
    );
    if (response.status === 404) {
      return { status: "not-found" };
    }
    if (!response.ok) {
      reportUnavailable(new Error(`CAP alert responded ${response.status}`));
      return { status: "unavailable" };
    }
    return {
      alert: capAlertPublicViewSchema.parse(await response.json()),
      status: "ok",
    };
  } catch (error) {
    reportUnavailable(error);
    return { status: "unavailable" };
  }
}

export type PastAlertsResult =
  | { alerts: CapAlertPublicView[]; status: "ok" }
  | { status: "unavailable" };

/**
 * Expired and cancelled public warnings, with whether the feed could be read.
 * The Past alerts page uses this so an unread feed is never shown as "none".
 */
export const fetchPastAlertsResult = cache(
  (): Promise<PastAlertsResult> =>
    sharedRead("cap:past", readPastAlerts, { isGood: isRead })
);

async function readPastAlerts(): Promise<PastAlertsResult> {
  try {
    const response = await fetch(`${env.CAP_API_URL}/api/cap/past`, {
      cache: "no-store",
      signal: AbortSignal.timeout(WARNING_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      reportUnavailable(
        new Error(`CAP past alerts responded ${response.status}`)
      );
      return { status: "unavailable" };
    }
    return {
      alerts: capAlertListPublicViewSchema.parse(await response.json()).data,
      status: "ok",
    };
  } catch (error) {
    reportUnavailable(error);
    return { status: "unavailable" };
  }
}

/**
 * The same list for the "recently ended" all-clear on the alerts page. Failure
 * yields an empty list: that card is supplementary, and the active feed, not
 * this one, decides whether the site says "unavailable".
 */
export const fetchPastAlerts = async (): Promise<CapAlertPublicView[]> => {
  const result = await fetchPastAlertsResult();
  return result.status === "ok" ? result.alerts : [];
};
