import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useEffect, useMemo } from "react";
import type { JanitorSession } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import { purgeExpiredWork, queueOf, workSender } from "@/lib/work-queue";

/**
 * The signed-in person's work queue, made once above the tabs so waiting jobs
 * replay on `online` whichever tab is open. It is kept in localStorage, so waiting
 * work survives closing the app and the end of the session: it waits for its owner
 * until it expires. Only a press that has said how much deletes any (`deleteJobs`).
 */
export function useWorkQueue(
  session: JanitorSession | null,
  personId: string | null
): WorkOutbox<WorkPayload> | null {
  const queue = useMemo(() => {
    if (session === null || personId === null) {
      return null;
    }
    return createWorkOutbox<WorkPayload>({
      ...queueOf(personId),
      send: workSender(session),
    });
  }, [session, personId]);

  // Old waiting work of anyone is dropped when the app is opened.
  useEffect(() => purgeExpiredWork(new Date()), []);
  useEffect(() => {
    // A home-screen app is mostly opened again without a new start.
    const onShown = () => {
      if (document.visibilityState === "visible") {
        // The open queue drops its own: it knows which job is being sent.
        queue?.refresh();
        purgeExpiredWork(new Date(), undefined, undefined, { open: personId });
      }
    };
    document.addEventListener("visibilitychange", onShown);
    return () => document.removeEventListener("visibilitychange", onShown);
  }, [queue, personId]);

  useEffect(() => (queue ? queue.start() : undefined), [queue]);
  return queue;
}
