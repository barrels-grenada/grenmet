import type { Route } from "next";
import Link from "next/link";
import { SeverityBadge } from "@/components/cap/severity-badge";
import type { CapPublicAlert } from "@/lib/cap-api";
import { primaryInfo } from "@/lib/cap-api";
import { capDeskHref } from "@/lib/cap-desk-paths";
import { getCapDeskUrl } from "@/lib/env";
import { relativeTime } from "./home-data";
import { loadAlerts } from "./home-loaders";
import { Panel, PanelEmpty, PanelUnavailable } from "./panel";

const MAX_ALERTS = 4;

export async function AlertsPanel({ className }: { className?: string }) {
  const alerts = await loadAlerts();
  const deskUrl = getCapDeskUrl();

  return (
    <Panel
      action={{ href: capDeskHref("/cap", deskUrl), label: "CAP composer" }}
      className={className}
      description="Public alerts currently in effect for Grenada"
      title="Active warnings"
    >
      {alerts.ok ? (
        <AlertRows
          alerts={alerts.data.data.slice(0, MAX_ALERTS)}
          deskUrl={deskUrl}
        />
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
    return <PanelEmpty>No alerts in effect. All clear.</PanelEmpty>;
  }

  return (
    <ul className="divide-y">
      {alerts.map((alert) => {
        const info = primaryInfo(alert);
        return (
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
                <p className="truncate text-sm font-medium">
                  {info?.headline ?? alert.identifier}
                </p>
                <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">
                  {info?.description ?? alert.note ?? "CAP alert"}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <SeverityBadge severity={info?.severity} />
                <span className="text-muted-foreground text-xs">
                  {relativeTime(alert.sent)}
                </span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
