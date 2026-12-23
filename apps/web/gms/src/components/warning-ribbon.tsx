import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import type { AlertsResult } from "@/lib/cap-alerts";
import { alertsLevel, alertsSummary, laterWarnings } from "@/lib/cap-alerts";
import { cn } from "@/lib/utils";
import { WARNING_LEVEL_SURFACE } from "@/lib/warning-level";

const DETAIL = {
  active: "Official alerts are in effect for the tri-island state.",
  later: "No alert is in effect yet. See where and when it starts.",
  unknown:
    "We cannot load alerts right now. This does not mean there are no alerts — listen to local radio or call NaDMA.",
};

/**
 * Full-width band above the masthead whenever a warning is in effect or starts later,
 * or the feed is down. Silent when there is neither — the header pill already says so.
 * An outage is spelled out, never shown as an all-clear.
 */
export function WarningRibbon({ alerts }: { alerts: AlertsResult }) {
  const level = alertsLevel(alerts);
  if (level === "none" && laterWarnings(alerts).length === 0) {
    return null;
  }
  let detail = DETAIL.active;
  if (level === "unknown") detail = DETAIL.unknown;
  if (level === "none") detail = DETAIL.later;

  return (
    <Link
      className={cn(
        "block",
        WARNING_LEVEL_SURFACE[level === "none" ? "unknown" : level]
      )}
      href="/alerts"
    >
      <span className="text-body leading-body mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 sm:px-6 xl:px-8">
        <TriangleAlertIcon aria-hidden="true" className="size-5 shrink-0" />
        <b className="font-bold">{alertsSummary(alerts)}</b>
        {/* Phones keep one line with "View alerts" beside the level (owner,
            10 Nov 2026). An outage keeps its advice on a second line, because
            it tells people what to do instead. */}
        <span
          className={cn(
            level === "unknown"
              ? "order-last basis-full sm:order-none sm:basis-auto"
              : "hidden sm:inline"
          )}
        >
          {detail}
        </span>
        <span className="ml-auto font-bold whitespace-nowrap underline">
          View alerts
        </span>
      </span>
    </Link>
  );
}
