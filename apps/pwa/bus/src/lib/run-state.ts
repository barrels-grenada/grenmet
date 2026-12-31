// What the driver's screens show for one run, worked out from the server's
// answer and the driver's own marks. Pure: no clock, no storage, no network.

import type { RunStepKind, RunStopView, RunView } from "@barrelsgd/api-client";
import { addDays, dayOf, MINUTE_MS, minutesBetween } from "@/lib/clock";

const STEPS: readonly unknown[] = ["start", "stop", "end", "undo", "reopen"];

export function isStep(value: unknown): value is RunStepKind {
  return STEPS.includes(value);
}

/** One press of the driver, with the time it was made. */
export interface Mark {
  /** For an undo or a reopen: the key of the mark it was made on, when known. */
  readonly corrects?: string;
  readonly madeAt: string;
  readonly runId: number;
  readonly step: RunStepKind;
  /** The stop on the driver's screen: a new timetable can move its place. */
  readonly stopId: number | null;
  readonly stopSequence: number | null;
}

/** A mark that is not sent yet. The server will know it by the same key. */
export interface WaitingMark extends Mark {
  readonly key: string;
}

/**
 * A mark that still waits on the phone can be taken back for as long as it may
 * wait there (12 hours): the server counts its own minutes from the arrival, and
 * the two then arrive together.
 */
const WAITING_UNDO_MS = 12 * 60 * MINUTE_MS;

const waitingUndo = (mark: Mark): string =>
  new Date(Date.parse(mark.madeAt) + WAITING_UNDO_MS).toISOString();

/**
 * The run as the driver knows it. `waiting` are marks the server has not
 * answered yet: they move the run on.
 */
export function withMarks(
  run: RunView,
  waiting: readonly WaitingMark[]
): RunView {
  let next = run;
  for (const mark of waiting) {
    if (mark.runId === run.runId) {
      next = moved(next, mark);
    }
  }
  return next;
}

const isMarked = (stop: RunStopView, mark: Mark): boolean =>
  stop.sequence === mark.stopSequence && stop.stopId === mark.stopId;

/** When the driver pressed Start; the server's time when it did not believe the phone. */
export function startOf(run: RunView): string | null {
  return run.startedAt && (run.startedPressedAt ?? run.startedAt);
}

/** When the driver pressed End, in the same way. */
export function endOf(run: RunView): string | null {
  return run.endedAt && (run.endedPressedAt ?? run.endedAt);
}

/** Whether a correction was made on the mark that stands now, as the server asks. */
const isMeant = (mark: Mark, standing: string | null): boolean =>
  mark.corrects === undefined || mark.corrects === standing;

function moved(run: RunView, mark: WaitingMark): RunView {
  // Transport's word is final: no mark moves a cancelled run.
  if (run.status === "cancelled") {
    return run;
  }
  switch (mark.step) {
    case "end":
      return run.status === "ended"
        ? run
        : {
            ...run,
            status: "ended",
            endedAt: mark.madeAt,
            endedPressedAt: mark.madeAt,
            reopenKey: mark.key,
            reopenUntil: waitingUndo(mark),
          };
    case "reopen":
      return isMeant(mark, run.reopenKey) ? reopened(run) : run;
    case "undo":
      if (!isMeant(mark, run.undoStopKey)) {
        return run;
      }
      return {
        ...run,
        stops: run.stops.map((stop) =>
          isMarked(stop, mark)
            ? { ...stop, reachedAt: null, reachedLate: false }
            : stop
        ),
        undoStopKey: null,
        undoStopSequence: null,
        undoStopUntil: null,
      };
    default:
      return drivenOn(run, mark);
  }
}

function reopened(run: RunView): RunView {
  if (run.status !== "ended") {
    return run;
  }
  const started = run.startedAt !== null || lastMarked(run) !== null;
  return {
    ...run,
    endedAt: null,
    endedPressedAt: null,
    reopenKey: null,
    reopenUntil: null,
    status: started ? "under_way" : "scheduled",
  };
}

function drivenOn(run: RunView, mark: WaitingMark): RunView {
  const started: RunView =
    run.status === "scheduled"
      ? {
          ...run,
          status: "under_way",
          startedAt: mark.madeAt,
          startedPressedAt: mark.madeAt,
        }
      : run;
  if (mark.step === "start") {
    return started;
  }
  // As on the server: the first mark of a stop stands until it is taken back.
  if (!started.stops.some((stop) => isMarked(stop, mark) && !stop.reachedAt)) {
    return started;
  }
  return {
    ...started,
    stops: started.stops.map((stop) =>
      isMarked(stop, mark) ? { ...stop, reachedAt: mark.madeAt } : stop
    ),
    undoStopKey: mark.key,
    undoStopSequence: mark.stopSequence,
    undoStopUntil: waitingUndo(mark),
  };
}

/** The stop mark that can still be taken back, or null. */
export function undoableStop(run: RunView, now: Date): RunStopView | null {
  if (run.undoStopUntil === null || now > new Date(run.undoStopUntil)) {
    return null;
  }
  return (
    run.stops.find(
      (stop) =>
        stop.sequence === run.undoStopSequence && stop.reachedAt !== null
    ) ?? null
  );
}

/** Whether this ended run can still be opened again. */
export function canReopen(run: RunView, now: Date): boolean {
  return (
    run.status === "ended" &&
    run.reopenUntil !== null &&
    now <= new Date(run.reopenUntil)
  );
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

export type RunStage =
  | "before-start"
  | "driving"
  | "last-stop"
  | "ended"
  | "cancelled";

export function stageOf(run: RunView): RunStage {
  if (run.status === "ended" || run.status === "cancelled") {
    return run.status;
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

/** A run may start this long after the timetable expects it to be over. */
const OPEN_AFTER_MS = 2 * 60 * MINUTE_MS;

/** When the timetable expects the run to be over. */
function lastTime(run: RunView): Date {
  const end = run.arrivesAt
    ? Date.parse(run.arrivesAt)
    : Date.parse(run.departsAt) + 60 * MINUTE_MS;
  const stops = run.stops.flatMap(({ scheduledAt }) =>
    scheduledAt ? [Date.parse(scheduledAt)] : []
  );
  return new Date(Math.max(end, ...stops));
}

/** The server's rule for a run of the day before that belongs to today's screens. */
function openPastMidnight(run: RunView, now: Date): boolean {
  if (run.status === "ended") {
    return canReopen(run, now);
  }
  if (run.status === "under_way") {
    return true;
  }
  const last = lastTime(run);
  return (
    dayOf(last) > run.serviceDate &&
    now.getTime() <= last.getTime() + OPEN_AFTER_MS
  );
}

/** Runs a saved list may still show: today's, and last night's that are still open. */
export function stillToday(runs: readonly RunView[], now: Date): RunView[] {
  const today = dayOf(now);
  return runs.filter(
    (run) =>
      run.serviceDate === today ||
      (run.serviceDate === addDays(today, -1) && openPastMidnight(run, now))
  );
}
