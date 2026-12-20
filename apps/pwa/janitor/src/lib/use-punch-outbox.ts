import { useOutboxReplay } from "@barrelsgd/pwa-kit/components/me-tab";
import type { PunchOutbox } from "@barrelsgd/pwa-kit/lib/punch-outbox";
import {
  clearAllPunchOutboxes,
  createPunchOutbox,
  localStorageOutboxStore,
} from "@barrelsgd/pwa-kit/lib/punch-outbox";
import { useEffect, useMemo } from "react";
import { punchSender } from "@/lib/me-source";
import type { JanitorSession } from "@/lib/session";

/** Wipes every queued punch on this phone (they wait in localStorage, per person, so they survive closing the app). */
export function clearQueuedPunches(): void {
  clearAllPunchOutboxes();
}

const PUNCH_KEY_PREFIX = "pwa-kit.punches.";

/**
 * Removes every stored punch queue except this person's: on a shared phone, a
 * queue left by someone whose session ended while the app was closed must not
 * outlive the next person's sign-in.
 */
function clearOthersPunches(personId: string): void {
  try {
    const keep = `${PUNCH_KEY_PREFIX}${personId}`;
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PUNCH_KEY_PREFIX) && key !== keep) {
        stale.push(key);
      }
    }
    for (const key of stale) {
      localStorage.removeItem(key);
    }
  } catch {
    // A phone that refuses storage has nothing to clear.
  }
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
  const outbox = useMemo(() => {
    if (session === null || personId === null) {
      return null;
    }
    return createPunchOutbox({
      ownerId: personId,
      send: punchSender(session),
      store: localStorageOutboxStore(personId),
    });
  }, [session, personId]);

  // Another person's queue on this phone is removed, also when it was left by an
  // earlier load of the app. This runs in an effect, not while rendering, so a
  // discarded render never wipes storage.
  useEffect(() => {
    if (personId !== null) {
      clearOthersPunches(personId);
    }
  }, [personId]);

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
