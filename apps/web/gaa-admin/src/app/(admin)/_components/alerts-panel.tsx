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
  /** The part that speaks: the most severe one in effect, or the one it starts with. */
  info: CapInfo | undefined;
  /** What still has to start: each part that raises the level, the earliest first. */
  steps: CapInfo[];
}

/** A missing or unreadable time neither ends a part nor delays it. */
function isOver(part: CapInfo, now: number): boolean {
  return Date.parse(part.expires ?? "") <= now;
}

function startsLater(part: CapInfo, now: number): boolean {
  return Date.parse(part.effective ?? "") > now;
}

/** The parts to come that raise the level above `level`, in the order they start. */
function stepsUp(coming: readonly CapInfo[], level: number): CapInfo[] {
  const start = (part: CapInfo) => Date.parse(part.effective ?? "");
  const inOrder = coming.toSorted(
    (a, b) =>
      start(a) - start(b) || severityRank(b.severity) - severityRank(a.severity)
  );
  let reached = level;
  return inOrder.filter((part) => {
    const higher = severityRank(part.severity) > reached;
    if (higher) reached = severityRank(part.severity);
    return higher;
  });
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
  // Before the start any level is a rise, so the first step is the start itself.
  const steps = stepsUp(
    open.filter((part) => startsLater(part, now)),
    info ? severityRank(info.severity) : -1
  );
  return {
    alert,
    inEffect: Boolean(info) || steps.length === 0,
    info: info ?? steps[0],
    steps,
  };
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

/** "Starts Thu 06:00 AST, Severe from Thu 12:00 AST": what is still to come. */
function startText({ inEffect, steps }: WarningLine): string {
  return steps
    .map((part, index) => {
      const at = new Date(part.effective ?? "");
      const when = `${WEEKDAY.format(at)} ${astClock(at)}`;
      return index === 0 && !inEffect
        ? `Starts ${when}`
        : `${part.severity} from ${when}`;
    })
    .join(", ");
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
              rest.flatMap(({ info, steps }) =>
                [info, ...steps].map((part) => part?.severity)
              )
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
