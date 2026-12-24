import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useEffect, useMemo } from "react";
import type { JanitorSession } from "@/lib/session";
import type { WorkJobOf, WorkPayload } from "@/lib/work-queue";
import {
  forgetPhotos,
  purgeExpiredWork,
  workSender,
  workStore,
} from "@/lib/work-queue";

/**
 * The signed-in person's work queue, made once above the tabs so waiting jobs
 * replay on `online` whichever tab is open. It is kept in localStorage, so waiting
 * work survives closing the app and the end of the session: it waits for its owner
 * until it expires; `onDropped` hears of waiting work that did, whoever made it. Only a press that has said how much deletes any (`deleteJobs`).
 */
export function useWorkQueue(
  session: JanitorSession | null,
  personId: string | null,
  onDropped?: (jobs: readonly WorkJobOf[]) => void
): WorkOutbox<WorkPayload> | null {
  const queue = useMemo(() => {
    if (session === null || personId === null) {
      return null;
    }
    return createWorkOutbox<WorkPayload>({
      onExpired: (jobs) => {
        forgetPhotos(jobs);
        onDropped?.(jobs.filter((job) => job.status === "pending"));
      },
      ownerId: personId,
      send: workSender(session),
      store: workStore(personId),
    });
  }, [session, personId, onDropped]);

  // Old waiting work of anyone is dropped when the app is opened.
  useEffect(() => {
    const dropped = purgeExpiredWork(new Date());
    onDropped?.(dropped);
  }, [onDropped]);
  useEffect(() => {
    // A home-screen app is mostly opened again without a new start.
    const onShown = () => {
      if (document.visibilityState === "visible") {
        // The open queue first: it holds its own list, and what storage refused.
        queue?.refresh();
        const dropped = purgeExpiredWork(
          new Date(),
          undefined,
          undefined,
          false
        );
        onDropped?.(dropped);
      }
    };
    document.addEventListener("visibilitychange", onShown);
    return () => document.removeEventListener("visibilitychange", onShown);
  }, [queue, onDropped]);

  useEffect(() => (queue ? queue.start() : undefined), [queue]);
  return queue;
}
