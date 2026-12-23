import type { Route } from "next";
import Link from "next/link";
import { SeverityBadge } from "@/components/cap/severity-badge";
import type { CapInfo, CapPublicAlert } from "@/lib/cap-api";
import { capDeskHref } from "@/lib/cap-desk-paths";
import { highestSeverity, severityRank } from "@/lib/cap-severity";
import { getCapDeskUrl } from "@/lib/env";
import { relativeTime } from "./home-data";
import { loadAlerts } from "./home-loaders";
import { astClock, dualClock } from "./next-issues";
import { Panel, PanelEmpty, PanelUnavailable } from "./panel";

const MAX_ALERTS = 4;
const WEEKDAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  weekday: "short",
});

interface WarningLine {
  alert: CapPublicAlert;
  /** False when the whole warning starts later. */
  inEffect: boolean;
  /** The part that speaks: the most severe one in effect, or else the one to come. */
  info: CapInfo | undefined;
  /** What still has to start: the whole warning, or a higher level in it. */
  later: CapInfo | undefined;
}

/** A missing or unreadable time neither ends a part nor delays it. */
function isOver(part: CapInfo, now: number): boolean {
  return Date.parse(part.expires ?? "") <= now;
}

function startsLater(part: CapInfo, now: number): boolean {
  return Date.parse(part.effective ?? "") > now;
}

function mostSevere(parts: readonly CapInfo[]): CapInfo | undefined {
  const highest = highestSeverity(parts.map((part) => part.severity));
  return parts.find((part) => (part.severity ?? "Unknown") === highest);
}

/**
 * One line per warning, or null when it is over: the feed can be half a minute old. A
 * warning that starts later is kept and marked. Without it the page would say that no
 * warning is in effect while one is on its way.
 */
function lineOf(alert: CapPublicAlert, now: number): WarningLine | null {
  const parts = alert.info ?? [];
  const open = parts.filter((part) => !isOver(part, now));
  if (parts.length > 0 && open.length === 0) return null;
  const info = mostSevere(open.filter((part) => !startsLater(part, now)));
  const next = mostSevere(
    open
      .filter((part) => startsLater(part, now))
      .sort(
        (a, b) => Date.parse(a.effective ?? "") - Date.parse(b.effective ?? "")
      )
  );
  if (next && !info) return { alert, inEffect: false, info: next, later: next };
  const rises = severityRank(next?.severity) > severityRank(info?.severity);
  return { alert, inEffect: true, info, later: rises ? next : undefined };
}

/** Those in effect first, then those that start later, each with the highest level on top. */
function linesOf(
  alerts: readonly CapPublicAlert[],
  now: number
): WarningLine[] {
  return alerts
    .flatMap((alert) => lineOf(alert, now) ?? [])
    .sort(
      (a, b) =>
        Number(b.inEffect) - Number(a.inEffect) ||
        severityRank(b.info?.severity) - severityRank(a.info?.severity)
    );
}

/** "Starts Thu 06:00 AST", or "Severe from Thu 06:00 AST" for a level that is to come. */
function startText({ inEffect, later }: WarningLine): string | null {
  if (!later?.effective) return null;
  const at = new Date(later.effective);
  const when = `${WEEKDAY.format(at)} ${astClock(at)}`;
  return inEffect ? `${later.severity} from ${when}` : `Starts ${when}`;
}

export async function AlertsPanel({ className }: { className?: string }) {
  const alerts = await loadAlerts();
  const deskUrl = getCapDeskUrl();

  return (
    <Panel
      action={{ href: capDeskHref("/cap", deskUrl), label: "CAP composer" }}
      className={className}
      description="Public warnings for Grenada: in effect first, the highest level on top"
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
  const now = Date.now();
  const lines = linesOf(alerts, now);
  if (lines.length === 0) {
    // Not an all-clear: that is a message of its own, and green alerts are not in this feed.
    // With its time, because a page that nobody touches stops refreshing.
    return (
      <PanelEmpty>
        No warning in effect at {dualClock(new Date(now))}. Green alerts are not
        in this list:{" "}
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

  const rest = lines.slice(MAX_ALERTS);
  return (
    <ul className="divide-y">
      {lines.slice(0, MAX_ALERTS).map((line) => (
        <WarningItem deskUrl={deskUrl} key={line.alert.id} line={line} />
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
          <SeverityBadge
            severity={highestSeverity(
              rest.flatMap(({ info, later }) => [
                info?.severity,
                later?.severity,
              ])
            )}
          />
        </li>
      ) : null}
    </ul>
  );
}

function WarningItem({
  deskUrl,
  line,
}: {
  deskUrl: string | undefined;
  line: WarningLine;
}) {
  const { alert, info } = line;
  const starts = startText(line);
  return (
    <li>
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
          {starts ? (
            <p className="mt-0.5 text-xs font-medium">{starts}</p>
          ) : null}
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
}
