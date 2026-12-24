import { callerFor } from "@barrelsgd/pwa-kit/lib/owner-call";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadSavedStop, saveStop } from "@/lib/bus-api";
import { timeNow } from "@/lib/clock";
import type { MyStop } from "@/lib/phone-store";
import { forget, keep, readKept } from "@/lib/phone-store";
import { sessionEnded } from "@/lib/problems";
import type { BusSession } from "@/lib/session";

export interface MyStopState {
  /** Nothing is on this phone and the account has not answered yet. */
  readonly asking: boolean;
  readonly choose: (stop: Pick<MyStop, "id" | "name">) => void;
  /** Transport removed the stop: the person has to choose again. */
  readonly drop: () => void;
  readonly stop: MyStop | null;
  /** Sends a choice the account does not have yet; does nothing otherwise. */
  readonly upload: () => Promise<void>;
}

/**
 * Where this person gets on. The phone's choice counts at once and goes to the
 * account as soon as it can; without a new choice the account's stop is used, so
 * another phone opens on the same stop.
 */
export function useMyStop(
  session: BusSession | null,
  ownerId: string | null,
  rides: boolean
): MyStopState {
  const [stop, setStop] = useState<MyStop | null>(() =>
    ownerId === null ? null : (readKept("stop", ownerId)?.value ?? null)
  );
  const [asking, setAsking] = useState(true);
  const sending = useRef(false);

  const put = useCallback(
    (next: MyStop) => {
      if (ownerId !== null) {
        keep("stop", ownerId, next, timeNow().toISOString());
        setStop(next);
      }
    },
    [ownerId]
  );

  const drop = useCallback(() => {
    if (ownerId !== null) {
      forget("stop", ownerId);
    }
    // The account has answered: there is nothing left to wait for.
    setAsking(false);
    setStop(null);
  }, [ownerId]);

  const upload = useCallback(async () => {
    if (session === null || ownerId === null || sending.current) {
      return;
    }
    const kept = readKept("stop", ownerId)?.value;
    if (!kept || kept.saved) {
      return;
    }
    sending.current = true;
    const outcome = await saveStop(
      callerFor(session, ownerId, sessionEnded),
      kept.id
    );
    sending.current = false;
    if (session.ownerId() !== ownerId) {
      return;
    }
    if (readKept("stop", ownerId)?.value.id !== kept.id) {
      // Another stop was chosen meanwhile: that one is the choice.
      await upload();
    } else if (outcome.ok) {
      put({ ...kept, saved: true });
    } else if (outcome.problem.kind === "not-found") {
      drop();
    }
  }, [drop, ownerId, put, session]);

  const load = useCallback(async () => {
    if (session === null || ownerId === null) {
      return;
    }
    const outcome = await loadSavedStop(session);
    if (session.ownerId() !== ownerId) {
      return;
    }
    setAsking(false);
    const kept = readKept("stop", ownerId)?.value;
    if (!outcome.ok || (kept && !kept.saved)) {
      return;
    }
    const { stopId, stopName } = outcome.value;
    if (stopId !== null && stopName !== null) {
      put({ id: stopId, name: stopName, saved: true });
    } else if (kept) {
      put({ ...kept, saved: false });
      await upload();
    }
  }, [ownerId, put, session, upload]);

  useEffect(() => {
    if (!rides || ownerId === null) {
      return;
    }
    const kept = readKept("stop", ownerId)?.value;
    void (kept && !kept.saved ? upload() : load());
  }, [load, ownerId, rides, upload]);

  return {
    asking,
    choose({ id, name }) {
      put({ id, name, saved: false });
      void upload();
    },
    drop,
    stop,
    upload,
  };
}
