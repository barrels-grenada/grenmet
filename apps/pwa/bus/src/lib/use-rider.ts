import type { NextBusBoard } from "@barrelsgd/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadNextBuses, loadTimetable, mayRide } from "@/lib/bus-api";
import { DAY_MS, dayOf, timeNow } from "@/lib/clock";
import { onReturn } from "@/lib/hooks";
import type { Kept, KeptCheckIn, MyStop } from "@/lib/phone-store";
import { forget, keep, readKept } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import type { ShownBus } from "@/lib/rider-answer";
import type { BusSession } from "@/lib/session";
import type { Timetable, Way } from "@/lib/timetable";
import type { Work } from "@/lib/use-work";

/** How often the next bus is asked while it is on screen. */
const BOARD_MS = 30_000;
const TIMETABLE_MAX_AGE_MS = DAY_MS / 4;
/** After a ride to work the app opens on the way home for this long. */
const HOME_AFTER_MS = 16 * 60 * 60 * 1000;
const RIDE_AFTER_ARRIVAL_MS = 15 * 60_000;
const RIDE_WITHOUT_ARRIVAL_MS = 90 * 60_000;

export interface Rider {
  readonly board: NextBusBoard | null;
  readonly checkIn: KeptCheckIn | null;
  readonly checkInAt: (bus: ShownBus, way: Way) => void;
  readonly choose: (stop: MyStop) => void;
  readonly forgetCheckIn: () => void;
  readonly loading: boolean;
  readonly officePhone: string | null;
  readonly problem: Problem | null;
  readonly reload: () => void;
  readonly stop: MyStop | null;
  readonly timetable: Kept<Timetable> | null;
  readonly timetableProblem: Problem | null;
}

/** Whether the ride of a check-in is still going on. */
export function isRiding(checkIn: KeptCheckIn | null, now: Date): boolean {
  if (checkIn === null) {
    return false;
  }
  const end =
    checkIn.arrivesAt === null
      ? Date.parse(checkIn.madeAt) + RIDE_WITHOUT_ARRIVAL_MS
      : Math.max(Date.parse(checkIn.arrivesAt), Date.parse(checkIn.madeAt)) +
        RIDE_AFTER_ARRIVAL_MS;
  return now.getTime() < end;
}

/** The way the app opens on: home after a ride to work, otherwise to work. */
export function openingWay(checkIn: KeptCheckIn | null, now: Date): Way {
  return checkIn?.way === "work" &&
    now.getTime() - Date.parse(checkIn.madeAt) < HOME_AFTER_MS
    ? "home"
    : "work";
}

export function useRider(options: {
  readonly active: boolean;
  readonly onRole: (rides: boolean) => void;
  readonly ownerId: string | null;
  readonly rides: boolean;
  readonly session: BusSession | null;
  readonly work: Work;
}): Rider {
  const { active, onRole, ownerId, rides, session, work } = options;
  const [stop, setStop] = useState<MyStop | null>(null);
  const [checkIn, setCheckIn] = useState<KeptCheckIn | null>(null);
  const [board, setBoard] = useState<NextBusBoard | null>(null);
  const [timetable, setTimetable] = useState<Kept<Timetable> | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [timetableProblem, setTimetableProblem] = useState<Problem | null>(
    null
  );
  const latest = useRef(0);
  const stopId = stop?.id ?? null;

  useEffect(() => {
    setBoard(null);
    if (ownerId === null) {
      setStop(null);
      setCheckIn(null);
      setTimetable(null);
      return;
    }
    setStop(readKept("stop", ownerId)?.value ?? null);
    setCheckIn(readKept("check-in", ownerId)?.value ?? null);
    setTimetable(readKept("timetable", ownerId));
    setPhone(readKept("phone", ownerId)?.value ?? null);
  }, [ownerId]);

  /** Without a stop there is nothing to ask but whether this person rides. */
  const askRole = useCallback(
    async (current: BusSession, id: number) => {
      const role = await mayRide(current);
      if (id !== latest.current) {
        return;
      }
      setLoading(false);
      setProblem(role.ok ? null : role.problem);
      if (role.ok) {
        onRole(role.value);
      }
    },
    [onRole]
  );

  const takeBoard = useCallback(
    (owner: string, next: NextBusBoard) => {
      onRole(true);
      setProblem(null);
      setBoard(next);
      if (next.officePhone) {
        setPhone(next.officePhone);
        keep("phone", owner, next.officePhone, next.checkedAt);
      }
    },
    [onRole]
  );

  const reload = useCallback(async () => {
    if (session === null || ownerId === null) {
      return;
    }
    latest.current += 1;
    const id = latest.current;
    // At the first opening the kept stop is not in the state yet.
    const asked = stopId ?? readKept("stop", ownerId)?.value.id ?? null;
    setLoading(true);
    if (asked === null) {
      await askRole(session, id);
      return;
    }
    const outcome = await loadNextBuses(session, asked);
    if (id !== latest.current || session.ownerId() !== ownerId) {
      return;
    }
    setLoading(false);
    if (outcome.ok) {
      takeBoard(ownerId, outcome.value);
      return;
    }
    setProblem(outcome.problem);
    if (outcome.problem.kind === "forbidden") {
      onRole(false);
    } else if (outcome.problem.kind === "not-found") {
      // Transport removed the stop: ask again instead of showing its old times.
      forget("stop", ownerId);
      setStop(null);
    }
  }, [askRole, onRole, ownerId, session, stopId, takeBoard]);

  const refreshTimetable = useCallback(async () => {
    if (session === null || ownerId === null) {
      return;
    }
    const kept = readKept("timetable", ownerId);
    const age = kept
      ? timeNow().getTime() - Date.parse(kept.savedAt)
      : Number.POSITIVE_INFINITY;
    if (
      kept &&
      age >= 0 &&
      age < TIMETABLE_MAX_AGE_MS &&
      dayOf(new Date(kept.savedAt)) === dayOf(timeNow())
    ) {
      setTimetableProblem(null);
      return;
    }
    const outcome = await loadTimetable(session);
    if (session.ownerId() !== ownerId) {
      return;
    }
    if (outcome.ok) {
      const savedAt = timeNow().toISOString();
      keep("timetable", ownerId, outcome.value, savedAt);
      setTimetable({ savedAt, value: outcome.value });
      setTimetableProblem(null);
    } else {
      setTimetableProblem(outcome.problem);
    }
  }, [ownerId, session]);

  // `reload` changes with the stop, so a new stop asks for its own buses.
  useEffect(() => {
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    if (rides) {
      void refreshTimetable();
    }
  }, [rides, refreshTimetable]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const run = () => {
      void reload();
      void refreshTimetable();
    };
    const timer = window.setInterval(run, BOARD_MS);
    const stopReturn = onReturn(run);
    return () => {
      window.clearInterval(timer);
      stopReturn();
    };
  }, [active, refreshTimetable, reload]);

  function choose(next: MyStop) {
    if (ownerId === null) {
      return;
    }
    keep("stop", ownerId, next, timeNow().toISOString());
    setBoard(null);
    setProblem(null);
    setStop(next);
  }

  function checkInAt(bus: ShownBus, way: Way) {
    if (ownerId === null || !work.outbox) {
      return;
    }
    const madeAt = timeNow().toISOString();
    const end = way === "work" ? bus.arrivesAt : bus.mineAt;
    const next: KeptCheckIn = {
      arrivesAt: end?.toISOString() ?? null,
      day: bus.day,
      madeAt,
      routeNumber: bus.routeNumber,
      tripId: bus.tripId,
      way,
    };
    keep("check-in", ownerId, next, madeAt);
    setCheckIn(next);
    void work.outbox.enqueue("check-in", {
      type: "check-in",
      day: bus.day,
      label: `Check-in on Route ${bus.routeNumber},`,
      madeAt,
      stopId: bus.boardingStopId,
      tripId: bus.tripId,
    });
  }

  function forgetCheckIn() {
    if (ownerId !== null) {
      forget("check-in", ownerId);
    }
    setCheckIn(null);
  }

  return {
    board,
    checkIn,
    checkInAt,
    choose,
    forgetCheckIn,
    loading,
    officePhone: phone,
    problem,
    reload: () => {
      void reload();
      void refreshTimetable();
    },
    stop,
    timetable,
    timetableProblem,
  };
}
