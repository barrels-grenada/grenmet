import { WARNING_SEVERITY_RANK } from "@barrelsgd/gms/warning-levels";
import type { AlertsResult } from "@/lib/cap-alerts";
import { laterWarnings } from "@/lib/cap-alerts";

/**
 * The time by the site's clock while an open page gets no answer; null while it does.
 * `KeepCurrent` sets it. Only then a page judges by itself that a warning is over: with
 * an answer the site does, and a phone's own clock can be wrong.
 */
let stoppedAt: number | null = null;
const listeners = new Set<() => void>();

export function setStoppedClock(time: number | null): void {
  stoppedAt = time;
  for (const listener of listeners) listener();
}

export function onStoppedClock(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the page gets no answer, so it can't know what holds now. */
export const isStopped = () => stoppedAt !== null;

/** The latest of these times that the stopped page has passed; 0 for none. */
export function latestPassed(times: readonly number[]): number {
  if (stoppedAt === null) return 0;
  const now = stoppedAt;
  return Math.max(0, ...times.filter((time) => time <= now));
}

const endOf = ({ expires }: { expires?: string | null }) =>
  expires ? Date.parse(expires) : Number.NaN;

export function endsOf(result: AlertsResult): number[] {
  if (result.status !== "ok") return [];
  return [
    ...result.groups.flatMap((group) => group.alerts),
    ...(result.later ?? []),
  ].map(endOf);
}

/** When each warning that was still to come starts. */
export const startsOf = (result: AlertsResult): number[] =>
  laterWarnings(result).map(({ starts }) => Date.parse(starts));

/** The warnings without those that were over at `time`. */
export function withoutEnded(result: AlertsResult, time: number): AlertsResult {
  if (result.status !== "ok" || time === 0) return result;
  const runs = (alert: { expires?: string | null }) => !(endOf(alert) <= time);
  const over = result.groups
    .flatMap((group) => group.alerts)
    .filter((alert) => alert.status === "Actual" && !runs(alert));
  return {
    ...result,
    activeCount: Math.max(0, result.activeCount - over.length),
    groups: result.groups.map((group) => ({
      ...group,
      alerts: group.alerts.filter(runs),
    })),
    later: result.later?.filter(runs),
  };
}

/**
 * The same for a status in words, on a stopped page. When it knows of no warning, nobody
 * knows what holds now: that is "unavailable", never "No active alerts". The same when a warning
 * was due to start, unless one at least as severe is in effect: "starts later" is over.
 */
export function knownInForce(result: AlertsResult, time: number): AlertsResult {
  const left = withoutEnded(result, time);
  if (left.status !== "ok") return left;
  const inEffect = left.groups
    .flatMap((group) => group.alerts)
    .filter((alert) => alert.status === "Actual");
  const later = laterWarnings(left);
  const covered = later
    .filter(({ starts }) => Date.parse(starts) <= time)
    .every(({ severity }) =>
      inEffect.some(
        (alert) =>
          WARNING_SEVERITY_RANK[alert.severity] <=
          WARNING_SEVERITY_RANK[severity]
      )
    );
  return covered && inEffect.length + later.length > 0
    ? left
    : { status: "unavailable" };
}
