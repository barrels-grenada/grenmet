// What waits on the phone when there is no signal: a driver's marks and a
// rider's check-in, in the pwa-kit work outbox (localStorage, one key per
// person). They go out once each, in the order they were made. The job's key is
// the mark's Idempotency-Key, so a repeat after a lost answer changes nothing.

import type { RunView } from "@barrelsgd/api-client";
import { ownedSender } from "@barrelsgd/pwa-kit/lib/owner-call";
import type { WorkJob, WorkResult } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  isWorkJobExpired,
  webStorageWorkStore,
} from "@barrelsgd/pwa-kit/lib/work-outbox";
import { sendCheckIn, sendRunStep, undoCheckIn } from "@/lib/bus-api";
import { timeText } from "@/lib/clock";
import { wipe, wipeOf } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import { sessionEnded } from "@/lib/problems";
import type { Mark } from "@/lib/run-state";
import { isStep } from "@/lib/run-state";
import type { BusSession } from "@/lib/session";

export type WorkPayload =
  | {
      readonly type: "mark";
      readonly mark: Mark;
      /** What the driver reads: "Palm Row", "Start of the 4:10 am run". */
      readonly label: string;
    }
  | {
      readonly type: "check-in";
      readonly day: string;
      readonly label: string;
      readonly madeAt: string;
      readonly stopId: number;
      readonly tripId: number;
    }
  | {
      /** Takes back the check-in on this bus. */
      readonly type: "check-in-undo";
      readonly day: string;
      readonly label: string;
      readonly madeAt: string;
      readonly tripId: number;
    };

export type BusJob = WorkJob<WorkPayload>;

const PREFIX = "bus.work.";

export function isWorkPayload(value: unknown): value is WorkPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.label !== "string") {
    return false;
  }
  if (v.type === "mark") {
    const mark = v.mark as Record<string, unknown> | null | undefined;
    return (
      typeof mark === "object" &&
      mark !== null &&
      typeof mark.runId === "number" &&
      typeof mark.madeAt === "string" &&
      isStep(mark.step)
    );
  }
  return (
    (v.type === "check-in-undo" ||
      (v.type === "check-in" && typeof v.stopId === "number")) &&
    typeof v.tripId === "number" &&
    typeof v.day === "string" &&
    typeof v.madeAt === "string"
  );
}

function localStorageOrNull(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function workStore(ownerId: string) {
  return webStorageWorkStore<WorkPayload>(
    `${PREFIX}${ownerId}`,
    localStorageOrNull(),
    isWorkPayload
  );
}

/** Wipes everybody's waiting work but the keeper's. */
export function clearWork(keepOwner: string): void {
  wipe(PREFIX, keepOwner);
}

/** Wipes what one person still had to send; somebody else's stays. */
export function clearWorkOf(ownerId: string): void {
  wipeOf(PREFIX, ownerId);
}

/** Waiting work of a person the phone still knows but who must sign in again. */
export function countWaiting(ownerId: string): number {
  return waitingKeys(ownerId).length;
}

/** The keys of a person's work that waits on this phone. */
export function waitingKeys(ownerId: string): readonly string[] {
  return workStore(ownerId)
    .load()
    .filter((job) => job.status === "pending")
    .map((job) => job.key);
}

/**
 * Waiting work that got too old to send (12 hours, the outbox's limit). Read
 * before the outbox opens and drops it, so the person can be told.
 */
export function takeExpired(ownerId: string, now: Date): readonly BusJob[] {
  const store = workStore(ownerId);
  const jobs = store.load();
  const old = jobs.filter(
    (job) => job.status === "pending" && isWorkJobExpired(job, now)
  );
  if (old.length > 0) {
    store.save(jobs.filter((job) => !old.includes(job)));
  }
  return old;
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
export function workSender(session: BusSession, listener: SentListener) {
  return ownedSender(
    session,
    async (job: BusJob, caller): Promise<WorkResult<WorkPayload>> => {
      const { payload } = job;
      if (payload.type === "check-in") {
        const outcome = await sendCheckIn(caller, {
          serviceDate: payload.day,
          stopId: payload.stopId,
          tripId: payload.tripId,
        });
        if (!outcome.ok) {
          return decide(outcome.problem);
        }
        listener.onCheckIn({
          madeAt: payload.madeAt,
          undoUntil: outcome.value.undoUntil,
        });
        return { outcome: "sent" };
      }
      if (payload.type === "check-in-undo") {
        const outcome = await undoCheckIn(caller, {
          serviceDate: payload.day,
          tripId: payload.tripId,
        });
        return outcome.ok ? { outcome: "sent" } : decide(outcome.problem);
      }
      const { mark } = payload;
      const outcome = await sendRunStep(
        caller,
        {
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
