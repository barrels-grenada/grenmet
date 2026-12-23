// What the driver's screens show for one run, worked out from the server's
// answer and the driver's own marks. Pure: no clock, no storage, no network.

import type { RunStepKind, RunStopView, RunView } from "@barrelsgd/api-client";
import { minutesBetween } from "@/lib/clock";

/** One press of the driver, with the time it was made. */
export interface Mark {
  readonly madeAt: string;
  readonly runId: number;
  readonly step: RunStepKind;
  readonly stopSequence: number | null;
}

/**
 * The run as the driver knows it. `waiting` are marks the server has not
 * answered yet: they move the run on. `sent` are this phone's marks it has: the
 * server keeps the time a mark arrived, so the driver's own times are put back.
 */
export function withMarks(
  run: RunView,
  waiting: readonly Mark[],
  sent: readonly Mark[] = []
): RunView {
  let next = run;
  for (const mark of sent) {
    if (mark.runId === run.runId) {
      next = ownTime(next, mark);
    }
  }
  for (const mark of waiting) {
    if (mark.runId === run.runId) {
      next = moved(next, mark);
    }
  }
  return next;
}

function ownTime(run: RunView, mark: Mark): RunView {
  if (mark.step === "stop") {
    return {
      ...run,
      stops: run.stops.map((stop) =>
        stop.sequence === mark.stopSequence && stop.reachedAt !== null
          ? { ...stop, reachedAt: mark.madeAt }
          : stop
      ),
    };
  }
  if (mark.step === "start") {
    return run.startedAt === null ? run : { ...run, startedAt: mark.madeAt };
  }
  return run.endedAt === null ? run : { ...run, endedAt: mark.madeAt };
}

function moved(run: RunView, mark: Mark): RunView {
  if (mark.step === "end") {
    return run.status === "ended"
      ? run
      : { ...run, status: "ended", endedAt: mark.madeAt };
  }
  const started: RunView =
    run.status === "scheduled"
      ? { ...run, status: "under_way", startedAt: mark.madeAt }
      : run;
  if (mark.step === "start") {
    return started;
  }
  return {
    ...started,
    stops: started.stops.map((stop) =>
      stop.sequence === mark.stopSequence
        ? { ...stop, reachedAt: mark.madeAt }
        : stop
    ),
  };
}

/** The furthest stop marked. */
export function lastMarked(run: RunView): RunStopView | null {
  return run.stops.findLast((stop) => stop.reachedAt !== null) ?? null;
}

/** The stops after the furthest one marked. A stop driven past is not among them. */
export function stopsAhead(run: RunView): RunStopView[] {
  const last = lastMarked(run)?.sequence ?? 0;
  return run.stops.filter((stop) => stop.sequence > last);
}

export type RunStage = "before-start" | "driving" | "last-stop" | "ended";

export function stageOf(run: RunView): RunStage {
  if (run.status === "ended") {
    return "ended";
  }
  if (run.status === "scheduled") {
    return "before-start";
  }
  return stopsAhead(run).length > 0 ? "driving" : "last-stop";
}

export interface EarlyWait {
  readonly minutesEarly: number;
  readonly stop: RunStopView;
  readonly until: string;
}

/**
 * Set while the bus stands too early at a stop with a fixed time. A stop with
 * an "about" time never holds the bus.
 */
export function earlyWait(run: RunView, now: Date): EarlyWait | null {
  if (stageOf(run) !== "driving") {
    return null;
  }
  const stop = lastMarked(run);
  if (!(stop?.timepoint && stop.scheduledAt && stop.reachedAt)) {
    return null;
  }
  const until = new Date(stop.scheduledAt);
  if (now >= until || new Date(stop.reachedAt) >= until) {
    return null;
  }
  return {
    minutesEarly: minutesBetween(stop.reachedAt, until),
    stop,
    until: stop.scheduledAt,
  };
}

/** The run to do next: the one under way, or the first that has not started. */
export function nextRun(runs: readonly RunView[]): RunView | null {
  return (
    runs.find((run) => run.status === "under_way") ??
    runs.find((run) => run.status === "scheduled") ??
    null
  );
}

/** Runs a saved list may still show on `today`: today's, and one still being driven. */
export function stillToday(runs: readonly RunView[], today: string): RunView[] {
  return runs.filter(
    (run) => run.serviceDate === today || run.status === "under_way"
  );
}

export function sameRun(run: RunView, tripId: number, day: string): boolean {
  return run.tripId === tripId && run.serviceDate === day;
}
