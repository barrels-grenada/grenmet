import type {
  CapSeverity,
  CapStatus,
  PublicWarning,
  PublicWarningGroup,
  PublicWarningLater,
} from "@barrelsgd/api-client";
import {
  severityLevel as issuedLevel,
  WARNING_SEVERITY_RANK,
} from "@barrelsgd/gms/warning-levels";
import type { WarningLevel } from "@/lib/warning-level";
import { WARNING_LEVEL_LABEL } from "@/lib/warning-level";

// Pure helpers for the public warning feed, safe in Server and Client
// Components. Fetching lives in cap.ts, which is server-only.
export type { CapSeverity, CapStatus } from "@barrelsgd/api-client";
/** The impact-based level one CAP severity maps to: the issued colour. */
export function severityLevel(severity: CapSeverity): WarningLevel {
  return issuedLevel(severity);
}
export type PublicAlert = PublicWarning;
export type HazardGroup = PublicWarningGroup;
export type LaterWarning = PublicWarningLater;

/**
 * What the GMS outlook says is in effect beyond the CAP warnings, as the
 * masthead and /alerts need it. It never changes the CAP level.
 * - `count`: Green alerts in effect.
 * - `other`: non-Green GMS items in effect with no CAP warning yet.
 * - `complete`: false when a source could not be read, so the list may be short.
 * `unavailable`: the outlook did not load at all.
 */
export type GreenStatus =
  | { status: "ok"; count: number; other: number; complete: boolean }
  | { status: "unavailable" };

export type AlertsResult =
  | {
      status: "ok";
      groups: HazardGroup[];
      activeCount: number;
      /** Parts that start later, also of a warning in effect. Name them with their start. */
      later?: LaterWarning[];
      /** Set on a page without an answer: more may be in effect than it knows. */
      mayBeMore?: true;
    }
  | { status: "unavailable" };

/** Real warnings that start later. They give no level and no number of active alerts. */
export function laterWarnings(result: AlertsResult): LaterWarning[] {
  return result.status === "ok"
    ? (result.later ?? []).filter((alert) => alert.status === "Actual")
    : [];
}

/** When the next warning or part starts or ends (epoch ms); undefined when none does. */
export function nextWarningChange(result: AlertsResult): number | undefined {
  if (result.status !== "ok") return undefined;
  const later = result.later ?? [];
  const times = [
    ...result.groups.flatMap((group) => group.alerts),
    ...later,
  ].flatMap((alert) => (alert.expires ? [Date.parse(alert.expires)] : []));
  times.push(...later.map((alert) => Date.parse(alert.starts)));
  const known = times.filter((time) => !Number.isNaN(time));
  return known.length > 0 ? Math.min(...known) : undefined;
}

/**
 * What a page shows of the warnings, as one text to compare: an open page asks
 * `/api/alerts/version` for the present one and reads itself again when they differ.
 * An Update or Cancel is a new CAP message, so the identifiers tell a change; the words
 * tell when a warning goes on to its next part.
 */
export function warningVersion(result: AlertsResult): string {
  if (result.status !== "ok") return result.status;
  const shown = [
    ...result.groups.flatMap((group) => group.alerts),
    ...(result.later ?? []),
  ];
  return JSON.stringify(
    shown.map((alert) => [
      alert.identifier,
      alert.status,
      alert.severity,
      alert.event,
      alert.headline,
      alert.areas,
      alert.expires,
      "starts" in alert ? alert.starts : null,
    ])
  );
}

/** The result as a page about some hazards shows it: the named groups alone. */
export function onlyGroups(
  result: AlertsResult,
  only: readonly string[] | undefined
): AlertsResult {
  return result.status === "ok" && only
    ? {
        ...result,
        groups: result.groups.filter((group) => only.includes(group.name)),
        later: result.later?.filter((alert) => only.includes(alert.group)),
      }
    : result;
}

/**
 * The non-`Actual` statuses present in a result. Drives the exercise banner:
 * during a drill every warning surface must say so, or a test message can be
 * mistaken for a live one.
 */
export function exerciseStatuses(result: AlertsResult): CapStatus[] {
  if (result.status !== "ok") {
    return [];
  }
  const shown = [
    ...result.groups.flatMap((group) => group.alerts),
    ...(result.later ?? []),
  ];
  return [...new Set(shown.map((alert) => alert.status))].filter(
    (status) => status !== "Actual"
  );
}

const NO_ACTIVE_ALERTS = "No active alerts";

/** The same words as the alert site; they take the place of "No active alerts". */
function withLater(summary: string, later: number): string {
  if (later === 0) {
    return summary;
  }
  const words =
    later === 1 ? "1 alert starts later" : `${later} alerts start later`;
  return summary === NO_ACTIVE_ALERTS ? words : `${summary} · ${words}`;
}

/**
 * What to say when no CAP warning is in effect. "No active alerts" is said
 * only when the GMS outlook is read in full and nothing is in effect. Anything
 * else in effect is named; an unreadable or incomplete read is never an
 * all-clear.
 */
function noWarningsSummary(green: GreenStatus | undefined): string {
  if (!green) {
    return NO_ACTIVE_ALERTS;
  }
  if (green.status === "unavailable") {
    return "Green alerts unavailable";
  }
  if (green.other > 0) {
    return green.other === 1
      ? "GMS alert in effect"
      : `${green.other} GMS alerts in effect`;
  }
  if (green.count > 0) {
    const words =
      green.count === 1
        ? "Green alert in effect"
        : `${green.count} Green alerts in effect`;
    return green.complete ? words : `${words} · may be incomplete`;
  }
  return green.complete
    ? NO_ACTIVE_ALERTS
    : "Alert information may be incomplete";
}

/**
 * The one status line every alert surface shows — header pill, mobile menu,
 * mobile accordion, desktop panel and the Alerts menu card: "No active
 * alerts", or the response level of the most severe alert with the count,
 * e.g. "Be prepared · 2 active". Naming the level keeps colour from being the
 * only signal (Warning Pattern Checklist, docs/design-system.md).
 */
export function alertsSummary(
  result: AlertsResult,
  green?: GreenStatus
): string {
  if (result.status === "unavailable") {
    return "Alerts unavailable";
  }
  if (result.activeCount === 0) {
    return withLater(noWarningsSummary(green), laterWarnings(result).length);
  }
  const level = alertsLevel(result);
  const count = result.mayBeMore
    ? "Alerts in effect"
    : `${result.activeCount} active`;
  // A count with no alert detail has no level to name; never pair it with
  // "No active alerts".
  return level === "none" || level === "unknown"
    ? count
    : WARNING_LEVEL_LABEL[level] + (result.mayBeMore ? "" : ` · ${count}`);
}

/**
 * The impact-based level for the whole feed: the most severe alert in effect
 * wins, so a red warning is never softened by the yellow ones beside it.
 */
export function alertsLevel(result: AlertsResult): WarningLevel {
  if (result.status === "unavailable") {
    return "unknown";
  }

  const severities = result.groups.flatMap((group) =>
    group.alerts
      .filter((alert) => alert.status === "Actual")
      .map((alert) => alert.severity)
  );
  if (severities.length === 0) {
    return "none";
  }

  const worst = severities.reduce((a, b) =>
    WARNING_SEVERITY_RANK[a] <= WARNING_SEVERITY_RANK[b] ? a : b
  );
  return severityLevel(worst);
}

/**
 * The level a surface should colour by. The CAP level, except that with no
 * warning in effect, a warning that starts later, a GMS item in effect or an
 * unread outlook is `unknown` (grey): only a fully read, empty outlook gets the
 * calm colour.
 */
export function alertsDisplayLevel(
  result: AlertsResult,
  green?: GreenStatus
): WarningLevel {
  const level = alertsLevel(result);
  if (level !== "none" || result.status !== "ok" || result.activeCount > 0) {
    return level;
  }
  if (laterWarnings(result).length > 0) {
    return "unknown";
  }
  if (!green) {
    return level;
  }
  if (green.status === "unavailable") {
    return "unknown";
  }
  // An incomplete read is grey even when Green items are listed: the calm
  // colour is only for a read that is complete and empty of other items.
  if (green.other > 0 || !green.complete) {
    return "unknown";
  }
  return "none";
}
