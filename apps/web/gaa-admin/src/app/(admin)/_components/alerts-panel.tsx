import type { Route } from "next";
import Link from "next/link";
import { SeverityBadge } from "@/components/cap/severity-badge";
import type { CapInfo, CapPublicAlert, CapSeverity } from "@/lib/cap-api";
import { capDeskHref } from "@/lib/cap-desk-paths";
import { highestSeverity, severityRank } from "@/lib/cap-severity";
import { getCapDeskUrl } from "@/lib/env";
import { relativeTime } from "./home-data";
import { loadAlerts } from "./home-loaders";
import { Panel, PanelEmpty, PanelUnavailable } from "./panel";

const MAX_ALERTS = 4;

/** The parts of a warning that have not ended; a warning in the feed has at least one. */
function openParts(alert: CapPublicAlert, now: number): CapInfo[] {
  const parts = alert.info ?? [];
  const open = parts.filter(
    (part) => !part.expires || new Date(part.expires).getTime() > now
  );
  return open.length > 0 ? open : parts;
}

/** One line per warning: its most severe open part speaks for it. The highest level first. */
function rankWarnings(
  alerts: readonly CapPublicAlert[],
  now: number = Date.now()
): {
  alert: CapPublicAlert;
  info: CapInfo | undefined;
  severity: CapSeverity;
}[] {
  return alerts
    .map((alert) => {
      const parts = openParts(alert, now);
      const severity = highestSeverity(parts.map((part) => part.severity));
      const info = parts.find(
        (part) => (part.severity ?? "Unknown") === severity
      );
      return { alert, info: info ?? parts[0], severity };
    })
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
}

export async function AlertsPanel({ className }: { className?: string }) {
  const alerts = await loadAlerts();
  const deskUrl = getCapDeskUrl();

  return (
    <Panel
      action={{ href: capDeskHref("/cap", deskUrl), label: "CAP composer" }}
      className={className}
      description="Public warnings in effect for Grenada, the highest level first"
      title="Active warnings"
    >
      {alerts.ok ? (
        <AlertRows alerts={alerts.data.data} deskUrl={deskUrl} />
      ) : (
        <PanelUnavailable message={alerts.message} />
      )}
    </Panel>
  );
}

function AlertRows({
  alerts,
  deskUrl,
}: {
  alerts: CapPublicAlert[];
  deskUrl: string | undefined;
}) {
  if (alerts.length === 0) {
    // Not an all-clear: that is a message of its own, and green alerts are not in this feed.
    return (
      <PanelEmpty>
        No warning in effect. Green alerts are not in this list:{" "}
        <Link
          className="underline underline-offset-4"
          href="/wxproducts/alerts"
        >
          open GMS alerts
        </Link>
        .
      </PanelEmpty>
    );
  }

  const ranked = rankWarnings(alerts);
  const rest = ranked.slice(MAX_ALERTS);
  return (
    <ul className="divide-y">
      {ranked.slice(0, MAX_ALERTS).map(({ alert, info, severity }) => (
        <li key={alert.id}>
          <Link
            className="hover:bg-muted focus-visible:ring-ring -mx-2 flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors outline-none focus-visible:ring-2"
            href={
              capDeskHref(
                `/cap/alerts/${encodeURIComponent(alert.identifier)}`,
                deskUrl
              ) as Route
            }
          >
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 text-sm font-medium">
                {info?.headline ?? alert.identifier}
              </p>
              <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">
                {info?.description ?? alert.note ?? "CAP alert"}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <SeverityBadge severity={severity} />
              <span className="text-muted-foreground text-xs">
                {relativeTime(alert.sent)}
              </span>
            </div>
          </Link>
        </li>
      ))}
      {rest.length > 0 ? (
        <li className="flex flex-wrap items-center gap-2 pt-2.5 text-sm">
          <Link
            className="underline underline-offset-4"
            href={capDeskHref("/cap", deskUrl) as Route}
          >
            And {rest.length} more
          </Link>
          <span className="text-muted-foreground text-xs">highest level:</span>
          <SeverityBadge severity={rest[0]?.severity} />
        </li>
      ) : null}
    </ul>
  );
}
