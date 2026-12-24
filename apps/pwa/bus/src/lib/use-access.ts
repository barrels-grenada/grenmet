import { useCallback, useEffect, useRef, useState } from "react";
import { loadAccess } from "@/lib/bus-api";
import { timeNow } from "@/lib/clock";
import { onReturn } from "@/lib/hooks";
import { keep, readKept } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import type { BusSession } from "@/lib/session";

/** Null while nobody has said it yet. */
export interface Roles {
  readonly drives: boolean | null;
  readonly rides: boolean | null;
}

export interface Access {
  readonly loading: boolean;
  /** A route refused this person: the part goes away at once. */
  readonly noDriver: () => void;
  readonly noRider: () => void;
  readonly problem: Problem | null;
  readonly reload: () => void;
  readonly roles: Roles;
}

const UNKNOWN: Roles = { drives: null, rides: null };

/**
 * Which parts this account may use, as the server says it. The last answer is
 * kept for a start without signal, and asked again whenever the app comes back.
 */
export function useAccess(session: BusSession, ownerId: string): Access {
  const [roles, setRoles] = useState<Roles>(
    () => readKept("roles", ownerId)?.value ?? UNKNOWN
  );
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<Problem | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    latest.current += 1;
    const id = latest.current;
    setLoading(true);
    const outcome = await loadAccess(session);
    if (id !== latest.current || session.ownerId() !== ownerId) {
      return;
    }
    setLoading(false);
    if (outcome.ok) {
      setProblem(null);
      setRoles({
        drives: outcome.value.canDrive,
        rides: outcome.value.canRide,
      });
    } else {
      setProblem(outcome.problem);
    }
  }, [ownerId, session]);

  useEffect(() => {
    const ask = () => void reload();
    ask();
    const stop = onReturn(ask);
    return () => {
      latest.current += 1;
      stop();
    };
  }, [reload]);

  useEffect(() => {
    if (roles.drives !== null && roles.rides !== null) {
      keep(
        "roles",
        ownerId,
        { drives: roles.drives, rides: roles.rides },
        timeNow().toISOString()
      );
    }
  }, [ownerId, roles]);

  const noDriver = useCallback(
    () => setRoles((old) => ({ ...old, drives: false })),
    []
  );
  const noRider = useCallback(
    () => setRoles((old) => ({ ...old, rides: false })),
    []
  );
  return {
    loading,
    noDriver,
    noRider,
    problem,
    reload: () => void reload(),
    roles,
  };
}
