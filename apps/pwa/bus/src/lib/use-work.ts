import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { onReturn } from "@/lib/hooks";
import { forgetEverything } from "@/lib/phone-store";
import type { BusSession } from "@/lib/session";
import type { BusJob, SentListener, WorkPayload } from "@/lib/work-queue";
import {
  clearWork,
  takeExpired,
  workSender,
  workStore,
} from "@/lib/work-queue";

/** A weak signal often comes back with no `online` event, so waiting work is tried this often. */
const RETRY_MS = 20_000;

const NO_JOBS: readonly BusJob[] = [];

export interface Work {
  readonly expired: readonly BusJob[];
  readonly forgetExpired: () => void;
  readonly jobs: readonly BusJob[];
  readonly outbox: WorkOutbox<WorkPayload> | null;
}

/**
 * The person's waiting work, made once above the tabs. It survives closing the
 * app and an ended session (the same person signs in again and it goes out).
 * Sign-out wipes it, and so does a different person signing in.
 */
export function useWork(
  session: BusSession | null,
  ownerId: string | null,
  listener: SentListener
): Work {
  const [expired, setExpired] = useState<readonly BusJob[]>(NO_JOBS);
  const outbox = useMemo(
    () =>
      session === null || ownerId === null
        ? null
        : createWorkOutbox<WorkPayload>({
            ownerId,
            send: workSender(session, listener),
            store: workStore(ownerId),
          }),
    [session, ownerId, listener]
  );

  useEffect(() => {
    if (ownerId === null || outbox === null) {
      return;
    }
    clearWork(ownerId);
    forgetEverything(ownerId);
    const old = takeExpired(ownerId, new Date());
    if (old.length > 0) {
      setExpired(old);
    }
    const stop = outbox.start();
    const retry = () => {
      if (outbox.list().some((job) => job.status === "pending")) {
        void outbox.flush();
      }
    };
    const timer = window.setInterval(retry, RETRY_MS);
    const stopReturn = onReturn(retry);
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
  const forgetExpired = useCallback(() => setExpired(NO_JOBS), []);
  return { expired, forgetExpired, jobs, outbox };
}

const noSubscribe = () => () => undefined;
const noJobs = () => NO_JOBS as BusJob[];
