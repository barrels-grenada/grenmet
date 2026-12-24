// What waits on the phone when there is no signal: a driver's marks and a
// rider's check-in, in the pwa-kit work outbox (localStorage, one key per
// person). They go out once each, in the order they were made. The job's key is
// the mark's Idempotency-Key, so a repeat after a lost answer changes nothing.

import type { RunView } from "@barrelsgd/api-client";
import type { OwnedSession } from "@barrelsgd/pwa-kit/lib/owner-call";
import { ownedSender } from "@barrelsgd/pwa-kit/lib/owner-call";
import type { WorkResult } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  isWorkJobExpired,
  webStorageWorkStore,
} from "@barrelsgd/pwa-kit/lib/work-outbox";
import { sendCheckIn, sendRunStep, undoCheckIn } from "@/lib/bus-api";
import { timeText } from "@/lib/clock";
import { keepNotSent, sweepNotSent } from "@/lib/not-sent";
import { peopleWith, wipeOf } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import { sessionEnded } from "@/lib/problems";
import type { BusJob, WorkPayload } from "@/lib/work-payload";
import { isWorkPayload } from "@/lib/work-payload";

const PREFIX = "bus.work.";

function localStorageOrNull(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** One storage key per person; `ownerId` is the opaque user id, never an email. */
export function workStore(ownerId: string) {
  return webStorageWorkStore<WorkPayload>(
    `${PREFIX}${ownerId}`,
    localStorageOrNull(),
    isWorkPayload
  );
}

/** What an outbox of this person's queue is made with, in whichever window. */
export function queueOf(ownerId: string) {
  return {
    // Two windows send one at a time, so a mark does not go out twice at once.
    lockName: `${PREFIX}${ownerId}`,
    onExpired: (jobs: readonly BusJob[]) => keepNotSent(ownerId, jobs),
    ownerId,
    store: workStore(ownerId),
  };
}

/** One stored job, as counted on a screen before a press deletes it. */
export interface CountedJob {
  readonly job: BusJob;
  readonly key: string;
  readonly ownerId: string;
  /** The server did not accept it, and its owner has not read that yet. */
  readonly refused: boolean;
}

export const countedJob = (job: BusJob): CountedJob => ({
  job,
  key: job.key,
  ownerId: job.ownerId,
  refused: job.status === "rejected",
});

/** The jobs on this phone, waiting or refused, of everyone `whose` accepts. */
export function jobsOf(whose: (ownerId: string) => boolean): CountedJob[] {
  const now = new Date();
  return peopleWith(PREFIX)
    .filter(whose)
    .flatMap((ownerId) =>
      workStore(ownerId)
        .load()
        .filter((job) => !isWorkJobExpired(job, now))
        .map((job) => ({ ...countedJob(job), ownerId }))
    );
}

/**
 * Deletes exactly these jobs. The only way work leaves this phone unsent, apart
 * from its age: whatever a screen did not count stays under the person who made it.
 */
export function deleteJobs(counted: readonly CountedJob[]): void {
  for (const ownerId of new Set(counted.map((job) => job.ownerId))) {
    const keys = new Set(
      counted.filter((job) => job.ownerId === ownerId).map((job) => job.key)
    );
    saveWork(
      ownerId,
      workStore(ownerId)
        .load()
        .filter((job) => !keys.has(job.key))
    );
  }
}

function saveWork(ownerId: string, jobs: BusJob[]): void {
  if (jobs.length > 0) {
    workStore(ownerId).save(jobs);
  } else {
    wipeOf(PREFIX, ownerId);
  }
}

/** Waiting work of a person the phone still knows but who must sign in again. */
export function countWaiting(ownerId: string): number {
  return jobsOf((id) => id === ownerId).filter(({ refused }) => !refused)
    .length;
}

/**
 * Drops work that got too old (12 hours, the outbox's limit) of everybody but
 * `open`, whose outbox drops its own: it knows which job is being sent. Each owner,
 * and nobody else, is told what was never sent.
 */
export function dropExpired(now: Date, open: string): void {
  for (const ownerId of peopleWith(PREFIX)) {
    if (ownerId === open) {
      continue;
    }
    const jobs = workStore(ownerId).load();
    const old = jobs.filter((job) => isWorkJobExpired(job, now));
    if (old.length > 0) {
      keepNotSent(ownerId, old);
      saveWork(
        ownerId,
        jobs.filter((job) => !old.includes(job))
      );
    }
  }
  sweepNotSent();
}

/** The server's final answers; everything else is tried again. */
const REFUSALS: readonly Problem["kind"][] = [
  "forbidden",
  "not-found",
  "conflict",
  "invalid",
];

function decide(problem: Problem): WorkResult<WorkPayload> {
  return REFUSALS.includes(problem.kind)
    ? { outcome: "rejected", code: problem.kind }
    : { outcome: "retry" };
}

/** A check-in the server took, named by the moment it was pressed. */
export interface ConfirmedCheckIn {
  readonly madeAt: string;
  readonly runId: number;
  /** Until when the server takes it back. */
  readonly undoUntil: string;
}

export interface SentListener {
  onCheckIn: (confirmed: ConfirmedCheckIn) => void;
  /** The server has a mark; `run` is how the run stands now. */
  onMark: (run: RunView) => void;
}

/**
 * Work belongs to the person who made it, never to whoever signs in next, so
 * every call here goes through `caller`. For somebody else it fails as an ended
 * session, and the job waits.
 */
export function workSender(session: OwnedSession, listener: SentListener) {
  return ownedSender(
    session,
    async (job: BusJob, caller): Promise<WorkResult<WorkPayload>> => {
      const { payload } = job;
      if (payload.type === "check-in") {
        const outcome = await sendCheckIn(caller, {
          pressedAt: payload.madeAt,
          serviceDate: payload.day,
          stopId: payload.stopId,
          tripId: payload.tripId,
        });
        if (!outcome.ok) {
          return decide(outcome.problem);
        }
        listener.onCheckIn({
          madeAt: payload.madeAt,
          runId: outcome.value.runId,
          undoUntil: outcome.value.undoUntil,
        });
        return { outcome: "sent" };
      }
      if (payload.type === "check-in-undo") {
        const outcome = await undoCheckIn(caller, {
          // The server leaves a newer check-in of another phone alone.
          pressedAt: payload.checkInMadeAt,
          serviceDate: payload.day,
          tripId: payload.tripId,
        });
        return outcome.ok ? { outcome: "sent" } : decide(outcome.problem);
      }
      const { mark } = payload;
      const outcome = await sendRunStep(
        caller,
        {
          // The server leaves a newer mark in the same place alone.
          correctsKey: mark.corrects,
          deviceTime: mark.madeAt,
          runId: mark.runId,
          step: mark.step,
          stopId: mark.stopId,
          stopSequence: mark.stopSequence,
        },
        job.key
      );
      if (!outcome.ok) {
        return decide(outcome.problem);
      }
      listener.onMark(outcome.value.run);
      return { outcome: "sent" };
    },
    sessionEnded
  );
}

function madeAt(payload: WorkPayload): string {
  return payload.type === "mark" ? payload.mark.madeAt : payload.madeAt;
}

/** "Palm Row 4:39 am" */
export function jobText(job: BusJob): string {
  return `${job.payload.label} ${timeText(madeAt(job.payload))}`;
}

/** A press that takes something back; the server allows it for some minutes. */
function takesBack({ payload }: BusJob): boolean {
  return (
    payload.type === "check-in-undo" ||
    (payload.type === "mark" &&
      (payload.mark.step === "undo" || payload.mark.step === "reopen"))
  );
}

/** Why the server refused it, and what follows. */
export function refusalText(job: BusJob): string {
  if (job.rejectCode === "conflict" && takesBack(job)) {
    return "It was too late for that. Nothing changed.";
  }
  if (job.payload.type !== "mark") {
    return job.rejectCode === "conflict"
      ? "This bus was not open for check-in."
      : "The check-in was not accepted.";
  }
  switch (job.rejectCode) {
    case "not-found":
      return "This run is no longer yours, or it is too old.";
    case "forbidden":
      return "Your account may not drive runs any more.";
    case "conflict":
      return "The stops of this run have changed. Look at the new list and press again.";
    default:
      return "Transport's system did not accept it.";
  }
}
