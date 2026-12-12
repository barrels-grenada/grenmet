import { useOutboxReplay } from "@barrelsgd/pwa-kit/components/me-tab";
import {
  clearAllPunchOutboxes,
  createPunchOutbox,
  localStorageOutboxStore,
  type PunchOutbox,
} from "@barrelsgd/pwa-kit/lib/punch-outbox";
import { useEffect, useMemo, useRef } from "react";
import { punchSender } from "@/lib/me-source";
import type { JanitorSession } from "@/lib/session";

function sessionStorageOrNull(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Wipes every queued punch on this phone (this app keeps them in sessionStorage). */
export function clearQueuedPunches(): void {
  clearAllPunchOutboxes(sessionStorageOrNull());
}

/**
 * The signed-in person's punch outbox, made once above the tabs so queued
 * punches replay on `online` whichever tab is open. It is wiped when the
 * session ends by itself and when a different person signs in. Sign-out wipes
 * it too (the Me tab).
 */
export function usePunchOutbox(
  session: JanitorSession | null,
  personId: string | null
): PunchOutbox | null {
  const lastPerson = useRef<string | null>(null);
  const outbox = useMemo(() => {
    if (session === null || personId === null) {
      return null;
    }
    return createPunchOutbox({
      ownerId: personId,
      send: punchSender(session),
      store: localStorageOutboxStore(personId, sessionStorageOrNull()),
    });
  }, [session, personId]);

  // A different person on this phone starts with nothing queued. This runs in
  // an effect, not while rendering, so a discarded render never wipes storage.
  useEffect(() => {
    if (outbox === null || personId === null) {
      return;
    }
    if (lastPerson.current !== null && lastPerson.current !== personId) {
      clearQueuedPunches();
      outbox.clear();
    }
    lastPerson.current = personId;
  }, [outbox, personId]);

  useEffect(() => {
    if (session === null) {
      return;
    }
    return session.onEnded(() => {
      outbox?.clear();
      clearQueuedPunches();
    });
  }, [session, outbox]);

  useOutboxReplay(outbox);
  return outbox;
}
