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
 * A start or end can bring a more severe part that the feed did not show.
 * Only a red warning still in force can cover that gap, and only for the level.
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
  const mayHaveChanged =
    real(result.groups).some((alert) => endOf(alert) <= surely) ||
    laterWarnings(result).some(({ starts }) => Date.parse(starts) <= possibly);
  const covered =
    !mayHaveChanged ||
    inEffect.some(
      (alert) => alert.severity === "Extreme" && !(endOf(alert) <= possibly)
    );
  if (!covered || inEffect.length + laterWarnings(left).length === 0) {
    return { status: "unavailable" };
  }
  const known =
    !mayHaveChanged && inEffect.every((alert) => !(endOf(alert) <= possibly));
  return known ? left : { ...left, mayBeMore: true };
}
