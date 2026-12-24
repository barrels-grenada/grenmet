import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { onReturn } from "@/lib/hooks";
import { forgetNotSent, notSentText, onNotSentChange } from "@/lib/not-sent";
import { forgetOthers } from "@/lib/phone-store";
import type { BusSession } from "@/lib/session";
import type { BusJob, WorkPayload } from "@/lib/work-payload";
import type { SentListener } from "@/lib/work-queue";
import { dropExpired, queueOf, workSender } from "@/lib/work-queue";

/** A weak signal often comes back with no `online` event, so waiting work is tried this often. */
const RETRY_MS = 20_000;

const NO_JOBS: readonly BusJob[] = [];

export interface Work {
  /** Waited too long and is gone; the person has not read that yet. */
  readonly expired: readonly BusJob[];
  readonly forgetExpired: () => void;
  readonly jobs: readonly BusJob[];
  readonly outbox: WorkOutbox<WorkPayload> | null;
}

/**
 * The person's waiting work, made once above the tabs. It survives closing the
 * app and the end of the session: it waits for its owner until it is too old. Only
 * a press that has said how much deletes any (`deleteJobs`).
 */
export function useWork(
  session: BusSession | null,
  ownerId: string | null,
  listener: SentListener
): Work {
  const outbox = useMemo(
    () =>
      session === null || ownerId === null
        ? null
        : createWorkOutbox<WorkPayload>({
            ...queueOf(ownerId),
            send: workSender(session, listener),
          }),
    [session, ownerId, listener]
  );

  useEffect(() => {
    if (ownerId === null || outbox === null) {
      return;
    }
    forgetOthers(ownerId);
    const dropOld = () => {
      outbox.refresh();
      dropExpired(new Date(), ownerId);
    };
    dropOld();
    const stop = outbox.start();
    const retry = () => {
      if (outbox.list().some((job) => job.status === "pending")) {
        void outbox.flush();
      }
    };
    const timer = window.setInterval(retry, RETRY_MS);
    // A home-screen app is mostly opened again without a new start.
    const stopReturn = onReturn(() => {
      dropOld();
      retry();
    });
    return () => {
      window.clearInterval(timer);
      stopReturn();
      stop();
    };
  }, [outbox, ownerId]);

  const jobs = useSyncExternalStore(
    outbox ? outbox.subscribe : noSubscribe,
    outbox ? outbox.list : noJobs,
    noJobs
  );
  const notSent = useSyncExternalStore(
    onNotSentChange,
    () => notSentText(ownerId),
    () => "[]"
  );
  const expired = useMemo(() => JSON.parse(notSent) as BusJob[], [notSent]);
  const forgetExpired = useCallback(() => {
    if (ownerId !== null) {
      forgetNotSent(ownerId, expired);
    }
  }, [expired, ownerId]);
  return { expired, forgetExpired, jobs, outbox };
}

const noSubscribe = () => () => undefined;
const noJobs = () => NO_JOBS as BusJob[];
