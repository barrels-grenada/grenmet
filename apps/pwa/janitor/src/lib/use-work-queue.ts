import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useEffect, useMemo } from "react";
import type { JanitorSession } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import { purgeExpiredWork, workSender, workStore } from "@/lib/work-queue";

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
      ownerId: personId,
      send: workSender(session),
      store: workStore(personId),
    });
  }, [session, personId]);

  // Old waiting work of anyone is dropped when the app starts.
  useEffect(() => {
    purgeExpiredWork(new Date());
  }, []);

  useEffect(() => (queue ? queue.start() : undefined), [queue]);
  return queue;
}
