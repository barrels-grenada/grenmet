import {
  CircleCheckIcon,
  CircleHelpIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { AlertsResult, GreenStatus } from "@/lib/cap-alerts";
import {
  alertsDisplayLevel,
  alertsSummary,
  laterWarnings,
} from "@/lib/cap-alerts";
import { cn } from "@/lib/utils";

/**
 * The alert status icon: a check only for a fully read, empty outlook; an
 * information mark for Green alerts in effect or a warning that starts later; a
 * question mark when a feed
 * can't be read or is incomplete; the warning triangle when a warning is in
 * effect. Each state has its own shape, so none relies on colour alone.
 */
export function AlertsIcon({
  alerts,
  green,
  className,
}: {
  alerts: AlertsResult;
  green?: GreenStatus;
  className?: string;
}) {
  let Icon = TriangleAlertIcon;
  if (alerts.status === "unavailable") {
    Icon = CircleHelpIcon;
  } else if (alerts.activeCount === 0) {
    const level = alertsDisplayLevel(alerts, green);
    const read = !green || (green.status === "ok" && green.complete);
    if (read && laterWarnings(alerts).length > 0) Icon = InfoIcon;
    else if (level === "unknown") Icon = CircleHelpIcon;
    else if (green?.status === "ok" && green.count > 0) Icon = InfoIcon;
    else Icon = CircleCheckIcon;
  }
  return <Icon aria-hidden="true" className={cn("shrink-0", className)} />;
}

/**
 * The status in words. Screen readers only by default; the masthead shows
 * them from a breakpoint up (`className`), never on phones, where the warning
 * ribbon spells out active alerts (owner decisions, 30 Sep and 10 Nov 2026).
 */
export function AlertsSummary({
  alerts,
  className = "sr-only",
  green,
}: {
  alerts: AlertsResult;
  className?: string;
  green?: GreenStatus;
}) {
  return <span className={className}>{alertsSummary(alerts, green)}</span>;
}
