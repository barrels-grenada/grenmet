import type { NextBusBoard } from "@barrelsgd/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadNextBuses, loadTimetable } from "@/lib/bus-api";
import { addDays, DAY_MS, dayOf, timeNow } from "@/lib/clock";
import { onReturn } from "@/lib/hooks";
import type { Kept, KeptCheckIn, MyStop } from "@/lib/phone-store";
import { forget, keep, readKept } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import type { KnownCancellation, ShownBus } from "@/lib/rider-answer";
import type { BusSession } from "@/lib/session";
import type { Timetable, Way } from "@/lib/timetable";
import { directionOf } from "@/lib/timetable";
import { useMyStop } from "@/lib/use-my-stop";
import type { Work } from "@/lib/use-work";
import type { ConfirmedCheckIn } from "@/lib/work-queue";

/** How often the next bus is asked while it is on screen. */
const BOARD_MS = 30_000;
const TIMETABLE_MAX_AGE_MS = DAY_MS / 4;
/** After a ride to work the app opens on the way home for this long. */
const HOME_AFTER_MS = 16 * 60 * 60 * 1000;
const RIDE_AFTER_ARRIVAL_MS = 15 * 60_000;
const RIDE_WITHOUT_ARRIVAL_MS = 90 * 60_000;

/** The last answer for each way. */
type Boards = Readonly<Record<Way, NextBusBoard | null>>;

export interface Rider {
  /** The account is asked for the stop; the picker would be too early. */
  readonly askingStop: boolean;
  readonly board: NextBusBoard | null;
  readonly checkIn: KeptCheckIn | null;
  readonly checkInAt: (bus: ShownBus, way: Way) => void;
  readonly choose: (stop: Pick<MyStop, "id" | "name">) => void;
  readonly forgetCheckIn: () => void;
  /** The cancellations this phone heard of, also in an earlier opening. */
  readonly known: readonly KnownCancellation[];
  readonly loading: boolean;
  readonly officePhone: string | null;
  /** The answer for the other way: a public holiday holds for both. */
  readonly otherBoard: NextBusBoard | null;
  readonly problem: Problem | null;
  readonly reload: () => void;
  readonly stop: MyStop | null;
  readonly timetable: Kept<Timetable> | null;
  readonly timetableProblem: Problem | null;
  /** Takes the check-in on screen back. */
  readonly undoCheckIn: () => void;
  readonly way: Way;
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
function openingWay(checkIn: KeptCheckIn | null, now: Date): Way {
  return checkIn?.way === "work" &&
    now.getTime() - Date.parse(checkIn.madeAt) < HOME_AFTER_MS
    ? "home"
    : "work";
}

/** The check-in on screen, with what the server just answered to this press. */
function withAnswerOf(
  checkIn: KeptCheckIn | null,
  confirmed: ConfirmedCheckIn | null
): KeptCheckIn | null {
  return checkIn && confirmed?.madeAt === checkIn.madeAt
    ? { ...checkIn, runId: confirmed.runId, undoUntil: confirmed.undoUntil }
    : checkIn;
}

/** What is known after an answer: it replaces the last one for that stop and way. */
function withAnswer(
  known: readonly KnownCancellation[],
  board: NextBusBoard,
  way: Way
): KnownCancellation[] {
  const yesterday = addDays(dayOf(timeNow()), -1);
  return [
    ...known.filter(
      ({ bus, stopId }) =>
        bus.serviceDate >= yesterday &&
        !(stopId === board.stopId && bus.direction === directionOf(way))
    ),
    ...board.cancelled.map((bus) => ({ bus, stopId: board.stopId })),
  ];
}

export function useRider(options: {
  readonly active: boolean;
  /** The way the person chose, or null to open on the likely one. */
  readonly chosenWay: Way | null;
  /** The last check-in the server took. */
  readonly confirmed: ConfirmedCheckIn | null;
  readonly onRefused: () => void;
  readonly ownerId: string | null;
  readonly rides: boolean;
  readonly session: BusSession | null;
  readonly work: Work;
}): Rider {
  const { active, onRefused, ownerId, rides, session, work } = options;
  const [checkIn, setCheckIn] = useState<KeptCheckIn | null>(null);
  const [boards, setBoards] = useState<Boards>({ home: null, work: null });
  const [known, setKnown] = useState<readonly KnownCancellation[]>([]);
  const [timetable, setTimetable] = useState<Kept<Timetable> | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [timetableProblem, setTimetableProblem] = useState<Problem | null>(
    null
  );
  const latest = useRef(0);
  const myStop = useMyStop(session, ownerId, rides);
  const { drop, stop, upload } = myStop;
  const stopId = stop?.id ?? null;
  const way = options.chosenWay ?? openingWay(checkIn, timeNow());
  const rideWay =
    checkIn !== null && isRiding(checkIn, timeNow()) ? checkIn.way : null;

  useEffect(() => {
    if (ownerId === null) {
      setCheckIn(null);
      setTimetable(null);
      setKnown([]);
      return;
    }
    setCheckIn(readKept("check-in", ownerId)?.value ?? null);
    setTimetable(readKept("timetable", ownerId));
    setKnown(readKept("cancelled", ownerId)?.value ?? []);
    setPhone(readKept("phone", ownerId)?.value ?? null);
  }, [ownerId]);

  const reload = useCallback(async () => {
    if (session === null || ownerId === null || !rides || stopId === null) {
      return;
    }
    latest.current += 1;
    const id = latest.current;
    setLoading(true);
    const take = (next: NextBusBoard, asked: Way) => {
      setBoards((old) => ({ ...old, [asked]: next }));
      setKnown((old) => withAnswer(old, next, asked));
      keep(
        "cancelled",
        ownerId,
        withAnswer(readKept("cancelled", ownerId)?.value ?? [], next, asked),
        next.checkedAt
      );
    };
    const isLatest = () =>
      id === latest.current && session.ownerId() === ownerId;
    if (rideWay !== null && rideWay !== way) {
      // The bus the rider sits on goes the other way: is it cancelled?
      void loadNextBuses(session, stopId, directionOf(rideWay)).then((ride) => {
        if (ride.ok && isLatest()) {
          take(ride.value, rideWay);
        }
      });
    }
    const outcome = await loadNextBuses(session, stopId, directionOf(way));
    if (!isLatest()) {
      return;
    }
    setLoading(false);
    if (outcome.ok) {
      const next = outcome.value;
      setProblem(null);
      take(next, way);
      if (next.officePhone) {
        setPhone(next.officePhone);
        keep("phone", ownerId, next.officePhone, next.checkedAt);
      }
      return;
    }
    setProblem(outcome.problem);
    if (outcome.problem.kind === "forbidden") {
      onRefused();
    } else if (outcome.problem.kind === "not-found") {
      // Transport removed the stop: ask again instead of showing its old times.
      drop();
    }
  }, [drop, onRefused, ownerId, rideWay, rides, session, stopId, way]);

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

  // `reload` changes with the stop and the way, so each asks for its own buses.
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
      void upload();
    };
    const timer = window.setInterval(run, BOARD_MS);
    const stopReturn = onReturn(run);
    return () => {
      window.clearInterval(timer);
      stopReturn();
    };
  }, [active, refreshTimetable, reload, upload]);

  const forgetCheckIn = useCallback(() => {
    if (ownerId !== null) {
      forget("check-in", ownerId);
    }
    setCheckIn(null);
  }, [ownerId]);

  // The refusal itself stays on screen in the waiting work until it was read.
  const refused =
    checkIn !== null &&
    work.jobs.some(
      ({ payload, status }) =>
        status === "rejected" &&
        payload.type === "check-in" &&
        payload.madeAt === checkIn.madeAt
    );
  useEffect(() => {
    if (refused) {
      forgetCheckIn();
    }
  }, [forgetCheckIn, refused]);

  function checkInAt(bus: ShownBus, onWay: Way) {
    if (ownerId === null || !work.outbox) {
      return;
    }
    const madeAt = timeNow().toISOString();
    const end = onWay === "work" ? bus.arrivesAt : bus.mineAt;
    const next: KeptCheckIn = {
      arrivesAt: end?.toISOString() ?? null,
      day: bus.day,
      departsAt: bus.departsAt.toISOString(),
      madeAt,
      routeNumber: bus.routeNumber,
      runId: null,
      tripId: bus.tripId,
      undoUntil: null,
      way: onWay,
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

  function undoCheckIn() {
    if (checkIn === null || !work.outbox) {
      return;
    }
    void work.outbox.enqueue("check-in-undo", {
      type: "check-in-undo",
      checkInMadeAt: checkIn.madeAt,
      day: checkIn.day,
      label: `Undo of the check-in on Route ${checkIn.routeNumber},`,
      madeAt: timeNow().toISOString(),
      tripId: checkIn.tripId,
    });
    forgetCheckIn();
  }

  // An answer belongs to one stop: after a change the old one is not shown.
  const boardFor = (direction: Way) =>
    boards[direction]?.stopId === stopId ? boards[direction] : null;

  return {
    askingStop: myStop.asking,
    board: boardFor(way),
    checkIn: withAnswerOf(checkIn, options.confirmed),
    checkInAt,
    choose(next) {
      setProblem(null);
      myStop.choose(next);
    },
    forgetCheckIn,
    known,
    loading,
    officePhone: phone,
    otherBoard: boardFor(way === "work" ? "home" : "work"),
    problem,
    reload: () => {
      void reload();
      void refreshTimetable();
    },
    stop,
    timetable,
    timetableProblem,
    undoCheckIn,
    way,
  };
}
