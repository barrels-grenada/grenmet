import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useEffect, useMemo } from "react";
import type { JanitorSession } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import {
  clearOthersWork,
  clearWorkOf,
  purgeExpiredWork,
  workSender,
  workStore,
} from "@/lib/work-queue";

/**
 * The signed-in person's work queue, made once above the tabs so waiting jobs
 * replay on `online` whichever tab is open. It is wiped when their session ends
 * by itself, on sign-out (the app) and when a different person signs in. It is
 * kept in localStorage, so waiting work survives closing the app.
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

  // Another person's waiting work, left on the phone, is wiped when this one signs in.
  useEffect(() => {
    if (personId !== null) {
      clearOthersWork(personId);
    }
  }, [personId]);

  useEffect(() => {
    if (session === null) {
      return;
    }
    return session.onEnded(() => {
      queue?.clear();
      // Only the person whose session ended: with another window open, somebody
      // else's work may be waiting on this phone.
      if (personId !== null) {
        clearWorkOf(personId);
      }
    });
  }, [session, queue, personId]);

  useEffect(() => (queue ? queue.start() : undefined), [queue]);
  return queue;
}
