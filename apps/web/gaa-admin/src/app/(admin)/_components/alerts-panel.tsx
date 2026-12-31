import type { Route } from "next";
import Link from "next/link";
import { SeverityBadge } from "@/components/cap/severity-badge";
import type { CapInfo, CapPublicAlert, CapSeverity } from "@/lib/cap-api";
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

export interface WarningLine {
  alert: CapPublicAlert;
  /** The most severe of the parts that are in effect at `moment`. */
  info: CapInfo | undefined;
  /** The next start after `moment`, and the highest level the warning has from then on. */
  later: { from: number; upTo: CapSeverity } | null;
  /** Now, or the start of a warning that has not begun. */
  moment: number;
  started: boolean;
}

/** A missing or unreadable time neither ends a part nor delays it. */
function endOf(part: CapInfo): number {
  const end = Date.parse(part.expires ?? "");
  return Number.isNaN(end) ? Number.POSITIVE_INFINITY : end;
}

function startOf(part: CapInfo): number {
  const start = Date.parse(part.effective ?? "");
  return Number.isNaN(start) ? Number.NEGATIVE_INFINITY : start;
}

/** An update can declare an area clear. That part keeps a severity, but warns of nothing. */
function isCleared(part: CapInfo): boolean {
  return part.response_types?.includes("AllClear") === true;
}

const levelOf = (parts: readonly CapInfo[]): CapSeverity =>
  highestSeverity(parts.map((part) => part.severity));

/**
 * One line per warning, or null when it is over or declared clear in all its parts: the
 * feed can be half a minute old. A warning that starts later is kept and marked. Without
 * it the page would say that no warning is in effect while one is on its way.
 *
 * The line speaks of one moment, so its headline, level and start belong together: now, or
 * the start of the warning. It does not retell what follows. It says when the next part
 * starts and how high the warning can go from then on.
 */
function lineOf(alert: CapPublicAlert, now: number): WarningLine | null {
  const parts = alert.info ?? [];
  const open = parts.filter((part) => endOf(part) > now && !isCleared(part));
  if (parts.length > 0 && open.length === 0) return null;
  const first = Math.min(...open.map(startOf));
  const started = open.length === 0 || first <= now;
  const moment = started ? now : first;
  const speaking = open.filter((part) => startOf(part) <= moment);
  const from = Math.min(...open.map(startOf).filter((start) => start > moment));
  const level = levelOf(speaking);
  return {
    alert,
    info: speaking.find((part) => (part.severity ?? "Unknown") === level),
    later: Number.isFinite(from)
      ? { from, upTo: levelOf(open.filter((part) => endOf(part) > from)) }
      : null,
    moment,
    started,
  };
}

/** Those in effect first, then those that start later, each with the highest level on top. */
export function linesOf(
  alerts: readonly CapPublicAlert[],
  now: number
): WarningLine[] {
  return alerts
    .flatMap((alert) => lineOf(alert, now) ?? [])
    .sort(
      (a, b) =>
        Number(b.started) - Number(a.started) ||
        severityRank(b.info?.severity) - severityRank(a.info?.severity)
    );
}

function clock(time: number): string {
  const at = new Date(time);
  return `${WEEKDAY.format(at)} ${astClock(at)}`;
}

/** "Starts Thu 06:00 AST. Next part starts Thu 12:00 AST, up to Severe": what is to come. */
export function startText({ later, moment, started }: WarningLine): string {
  const next = later
    ? `Next part starts ${clock(later.from)}, up to ${later.upTo}`
    : "";
  return [started ? "" : `Starts ${clock(moment)}`, next]
    .filter(Boolean)
    .join(". ");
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
              rest.flatMap(({ info, later }) => [info?.severity, later?.upTo])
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
