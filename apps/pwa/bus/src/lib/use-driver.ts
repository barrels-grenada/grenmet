import type { DriverRuns, RunStepKind, RunView } from "@barrelsgd/api-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadMyRuns } from "@/lib/bus-api";
import { dayOf, timeNow, timeText } from "@/lib/clock";
import { onReturn } from "@/lib/hooks";
import type { Kept } from "@/lib/phone-store";
import { keep, readKept } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import type { Mark } from "@/lib/run-state";
import { stillToday, withMarks } from "@/lib/run-state";
import type { BusSession } from "@/lib/session";
import type { Work } from "@/lib/use-work";
import type { SentListener } from "@/lib/work-queue";

/** How often an open app asks whether Transport changed the day's runs. */
const RELOAD_MS = 60_000;
/** A phone keeps this many of its own marks: far more than two days of runs. */
const KEPT_MARKS = 300;

export interface Driver {
  /** The day the runs on screen belong to is over, or the last load failed. */
  readonly current: boolean;
  readonly loading: boolean;
  readonly mark: (
    run: RunView,
    step: RunStepKind,
    stopSequence?: number
  ) => void;
  readonly officePhone: string | null;
  readonly problem: Problem | null;
  readonly reload: () => void;
  readonly runs: readonly RunView[];
  readonly savedAt: string | null;
}

/** Holds what the server said about marks; made before the outbox, which calls it. */
export function useSentMarks(ownerId: string | null) {
  const [base, setBase] = useState<Kept<DriverRuns> | null>(null);
  const [sent, setSent] = useState<readonly Mark[]>([]);
  /** Counts answered marks, so an older list never overwrites a newer run. */
  const answered = useRef(0);

  useEffect(() => {
    if (ownerId === null) {
      setBase(null);
      setSent([]);
      return;
    }
    setBase(readKept("runs", ownerId));
    setSent(readKept("marks", ownerId)?.value ?? []);
  }, [ownerId]);

  const listener = useMemo<SentListener>(
    () => ({
      onMark(mark, run, applied) {
        if (ownerId === null) {
          return;
        }
        answered.current += 1;
        const kept = readKept("runs", ownerId);
        if (kept) {
          const value = {
            ...kept.value,
            runs: kept.value.runs.map((item) =>
              item.runId === run.runId ? run : item
            ),
          };
          keep("runs", ownerId, value, kept.savedAt);
          setBase({ savedAt: kept.savedAt, value });
        }
        if (applied) {
          const marks = [
            ...(readKept("marks", ownerId)?.value ?? []),
            mark,
          ].slice(-KEPT_MARKS);
          keep("marks", ownerId, marks, timeNow().toISOString());
          setSent(marks);
        }
      },
    }),
    [ownerId]
  );
  return { answered, base, listener, sent, setBase };
}

export type SentMarks = ReturnType<typeof useSentMarks>;

/** The driver's day: today's runs with the driver's own marks laid over them. */
export function useDriver(options: {
  readonly active: boolean;
  readonly onRole: (drives: boolean) => void;
  readonly ownerId: string | null;
  readonly sentMarks: SentMarks;
  readonly session: BusSession | null;
  readonly work: Work;
}): Driver {
  const { active, onRole, ownerId, sentMarks, session, work } = options;
  const { answered, base, sent, setBase } = sentMarks;
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<Problem | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (session === null || ownerId === null) {
      return;
    }
    latest.current += 1;
    const id = latest.current;
    const answeredBefore = answered.current;
    setLoading(true);
    const outcome = await loadMyRuns(session);
    if (id !== latest.current || session.ownerId() !== ownerId) {
      return;
    }
    setLoading(false);
    if (!outcome.ok) {
      if (outcome.problem.kind === "forbidden") {
        onRole(false);
      }
      setProblem(outcome.problem);
      return;
    }
    onRole(true);
    setProblem(null);
    if (answeredBefore !== answered.current) {
      // A mark was answered meanwhile: this list may be older than that run.
      void reload();
      return;
    }
    const savedAt = timeNow().toISOString();
    keep("runs", ownerId, outcome.value, savedAt);
    setBase({ savedAt, value: outcome.value });
  }, [answered, onRole, ownerId, session, setBase]);

  useEffect(() => {
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const run = () => void reload();
    const timer = window.setInterval(run, RELOAD_MS);
    const stop = onReturn(run);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [active, reload]);

  const waiting = work.jobs.flatMap((job) =>
    job.status === "pending" && job.payload.type === "mark"
      ? [job.payload.mark]
      : []
  );
  const today = dayOf(timeNow());
  const all = (base?.value.runs ?? []).map((run) =>
    withMarks(run, waiting, sent)
  );
  const isToday = base?.value.day === today;

  function mark(run: RunView, step: RunStepKind, stopSequence?: number) {
    if (run.runId === null || !work.outbox) {
      return;
    }
    const stop = run.stops.find((item) => item.sequence === stopSequence);
    const label =
      stop?.stopName ??
      `${step === "start" ? "Start" : "End"} of the ${timeText(run.departsAt)} run,`;
    void work.outbox.enqueue("mark", {
      type: "mark",
      label,
      mark: {
        madeAt: timeNow().toISOString(),
        runId: run.runId,
        step,
        stopSequence: stop?.sequence ?? null,
      },
    });
  }

  return {
    current: isToday && problem === null,
    loading,
    mark,
    officePhone: base?.value.officePhone ?? null,
    problem,
    reload: () => void reload(),
    runs: isToday ? all : stillToday(all, today),
    savedAt: base?.savedAt ?? null,
  };
}
