import type {
  CapAlertListPublicView,
  CapAlertPublicView,
  CapInfoPublic,
} from "@barrelsgd/api-client";
import { capAlertListPublicViewSchema } from "@barrelsgd/api-client";
import { getCapApiBaseUrl } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

// CAP data types come from the OpenAPI-generated client so they can never drift
// from the FastAPI schemas. The portal reads only the public active-alert feed
// (the dashboard); warnings are issued in the CAP desk (apps/web/cap, #2277).
export type { CapLifecycleState, CapSeverity } from "@barrelsgd/api-client";

export type CapInfo = CapInfoPublic;
/** An alert as the anonymous public feeds carry it (no staff-only fields). */
export type CapPublicAlert = CapAlertPublicView;
export type CapPublicAlertList = CapAlertListPublicView;

/**
 * One read of a public CAP feed: its data, or `unavailable` when the feed
 * could not be reached or did not answer as expected. An unavailable feed is
 * never an empty list: an outage must not read as "no active alerts".
 */
export type CapFeed<T> = { status: "ok"; value: T } | { status: "unavailable" };

export function capPublicUrl(path: string): string {
  return new URL(path, getCapApiBaseUrl()).toString();
}

export function getLatestActiveAlerts(): Promise<CapFeed<CapPublicAlertList>> {
  return fetchCapJson("/api/cap/latest-active", (payload) =>
    capAlertListPublicViewSchema.parse(payload)
  );
}

/**
 * Reads one public CAP feed. A failure is reported (so the outage is seen)
 * and returned as `unavailable`, which each caller shows as a notice.
 */
async function fetchCapJson<T>(
  path: string,
  parse: (payload: unknown) => T
): Promise<CapFeed<T>> {
  try {
    const response = await fetch(capPublicUrl(path), { cache: "no-store" });
    if (!response.ok) {
      reportError(
        new Error(`CAP feed ${path} responded ${response.status}`),
        "cap-feed"
      );
      return { status: "unavailable" };
    }
    return { status: "ok", value: parse(await response.json()) };
  } catch (error) {
    reportError(error, "cap-feed");
    return { status: "unavailable" };
  }
}

export function primaryInfo(alert: { info?: CapInfo[] }): CapInfo | undefined {
  return alert.info?.[0];
}
