import { WARNING_SEVERITY_RANK } from "@barrelsgd/gms/warning-levels";
import type { AlertsResult } from "@/lib/cap-alerts";
import { laterWarnings } from "@/lib/cap-alerts";

/**
 * The time by the site's clock while an open page gets no answer; null while it does.
 * `KeepCurrent` sets it. Only then a page judges by itself that a warning is over: with
 * an answer the site does, and a phone's own clock can be wrong.
 *
 * `surely` is what has passed at least, by a clock that nobody can set but that can stand
 * still while a phone sleeps. `possibly` also counts what the phone's own clock went on.
 * Between the two the page can't know, so it takes no warning away.
 */
let stoppedAt: { possibly: number; surely: number } | null = null;
const listeners = new Set<() => void>();

export function setStoppedClock(
  surely: number | null,
  possibly = surely
): void {
  stoppedAt =
    surely === null || possibly === null ? null : { possibly, surely };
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

/** The latest of these times that the stopped page has passed by that clock; 0 for none. */
export function latestPassed(
  times: readonly number[],
  by: "possibly" | "surely"
): number {
  if (stoppedAt === null) return 0;
  const now = stoppedAt[by];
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

/** The warnings without those whose shown end had passed at `time`. */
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
 * The same for a status in words, on a stopped page. A list holds one part of each warning,
 * so past its end the warning can go on in another area, and one that was due to start may
 * have begun. Without a warning at least as severe that is still in effect, nobody knows what
 * holds now: that is "unavailable", never a lower level and never "No active alerts". With
 * one, the level holds and the number doesn't (`mayBeMore`). A warning that is over only by
 * the phone's own clock keeps its level: it may still be in force.
 */
export function knownInForce(
  result: AlertsResult,
  surely: number,
  possibly: number
): AlertsResult {
  const left = withoutEnded(result, surely);
  if (result.status !== "ok" || left.status !== "ok") return left;
  const real = (groups: typeof result.groups) =>
    groups
      .flatMap((group) => group.alerts)
      .filter((alert) => alert.status === "Actual");
  const inEffect = real(left.groups);
  const unsure = [
    ...real(result.groups).filter((alert) => endOf(alert) <= surely),
    ...laterWarnings(result).filter(
      ({ starts }) => Date.parse(starts) <= possibly
    ),
  ];
  const covered = unsure.every(({ severity }) =>
    inEffect.some(
      (alert) =>
        WARNING_SEVERITY_RANK[alert.severity] <= WARNING_SEVERITY_RANK[severity]
    )
  );
  if (!covered || inEffect.length + laterWarnings(left).length === 0) {
    return { status: "unavailable" };
  }
  const known =
    unsure.length === 0 &&
    inEffect.every((alert) => !(endOf(alert) <= possibly));
  return known ? left : { ...left, mayBeMore: true };
}
