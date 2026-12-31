import { describe, expect, it } from "vitest";
import { momentOn } from "@/lib/clock";
import type { RiderQuestion } from "@/lib/rider-answer";
import { answerRider, canCheckIn, cancellationOf } from "@/lib/rider-answer";
import { dayGroups } from "@/lib/timetable";
import {
  at,
  board,
  cancelledBus,
  liveBus,
  PALM_ROW,
  SEEN_BUS,
  SUNDAY,
  TUESDAY,
  timetable,
} from "@/test/bus-data";

function ask(time: string, over: Partial<RiderQuestion> = {}, day = TUESDAY) {
  return answerRider({
    board: null,
    now: momentOn(day, time),
    stopId: PALM_ROW.id,
    timetable: timetable(),
    way: "work",
    ...over,
  });
}

const time = (value: Date | undefined | null) => value?.toISOString();

describe("with signal", () => {
  it("shows what a driver marked, with the planned time", () => {
    const answer = ask("04:27", {
      board: board({ buses: [SEEN_BUS], checkedAt: at("04:27") }),
    });
    expect(answer.source).toBe("live");
    expect(answer.bus?.live?.lastStopName).toBe("Old Mill Junction");
    expect(time(answer.bus?.mineAt)).toBe(at("04:38"));
  });

  it("does not call an old answer live", () => {
    const answer = ask("04:35", {
      board: board({ buses: [SEEN_BUS], checkedAt: at("04:27") }),
    });
    expect(answer.source).toBe("saved");
    expect(answer.bus?.live).toBeNull();
  });

  it("leaves out buses home that have left and reads on in the timetable when the answer was cut off", () => {
    const left = (scheduledAt: string, tripId: number) =>
      liveBus({
        departsAt: at("06:20"),
        direction: "outbound",
        lastStopReachedAt: at("06:25"),
        scheduledAt: at(scheduledAt),
        tripId,
        underWay: true,
      });
    const answer = ask("07:00", {
      board: board({
        buses: [left("07:02", 102), left("07:10", 201), left("07:20", 202)],
        checkedAt: at("07:00"),
      }),
      way: "home",
    });
    // Not "no more buses today": the answer had no room for the 2:20 pm.
    expect(time(answer.bus?.departsAt)).toBe(at("14:20"));
    expect(answer.bus?.live).toBeNull();
  });

  it("reads on after the last bus to leave the airport, not the last to arrive", () => {
    const home = (departsAt: string, scheduledAt: string, tripId: number) =>
      liveBus({
        departsAt: at(departsAt),
        direction: "outbound",
        scheduledAt: at(scheduledAt),
        tripId,
      });
    const answer = ask("06:00", {
      board: board({
        buses: [
          home("06:20", "07:02", 102),
          home("06:30", "07:10", 201),
          // The long way round: it arrives after the bus of 10:20 pm.
          home("14:20", "23:10", 107),
        ],
        checkedAt: at("06:00"),
      }),
      way: "home",
    });
    expect(answer.after.map((bus) => time(bus.departsAt))).toEqual([
      at("06:30"),
      at("14:20"),
    ]);
    const later = ask("06:35", {
      board: board({
        buses: [
          {
            ...home("06:20", "07:02", 102),
            lastStopReachedAt: at("06:21"),
            underWay: true,
          },
          {
            ...home("06:30", "07:10", 201),
            lastStopReachedAt: at("06:31"),
            underWay: true,
          },
          home("14:20", "23:10", 107),
        ],
        checkedAt: at("06:35"),
      }),
      way: "home",
    });
    expect(time(later.bus?.departsAt)).toBe(at("14:20"));
    expect(later.after.map((bus) => time(bus.departsAt))).toEqual([
      at("22:20"),
    ]);
  });

  it("trusts a complete answer over the timetable: a bus that ended is gone", () => {
    const answer = ask("04:30", {
      board: board({ buses: [], checkedAt: at("04:30") }),
    });
    expect(answer.bus).toBeNull();
    // It had room to name a bus of tomorrow and did not: none runs.
    expect(answer.tomorrow).toBeNull();
  });

  it("knows its bus again after a new timetable gave it another id", () => {
    const answer = ask("04:20", {
      board: board({
        buses: [
          liveBus({ tripId: 901 }),
          liveBus({
            departsAt: at("04:47"),
            scheduledAt: at("05:15"),
            tripId: 902,
          }),
          liveBus({
            departsAt: at("12:10"),
            scheduledAt: at("12:38"),
            shiftName: "2:00 pm",
            tripId: 903,
          }),
        ],
        checkedAt: at("04:20"),
      }),
    });
    expect(answer.bus?.firstStopName).toBe("Fern Valley");
    // The full answer reads on in the timetable, but not with the same bus again.
    expect(answer.after.map((bus) => bus.tripId)).toEqual([902, 903]);
  });

  it("gives no time for a stop on the way home without one", () => {
    const answer = ask("14:10", {
      board: board({
        buses: [
          liveBus({
            departsAt: at("14:20"),
            direction: "outbound",
            scheduledAt: null,
            tripId: 107,
          }),
        ],
        checkedAt: at("14:10"),
      }),
      way: "home",
    });
    expect(answer.bus?.mineAt).toBeNull();
    expect(time(answer.bus?.departsAt)).toBe(at("14:20"));
  });
});

describe("a stop the timetable gives no time", () => {
  const without = (direction: "inbound" | "outbound") => {
    const plan = timetable();
    const trips = plan.detail.trips
      .filter((trip) => trip.direction === direction)
      .map((trip) => ({
        ...trip,
        stops: trip.stops.map((stop) =>
          stop.stopId === PALM_ROW.id ? { ...stop, time: null } : stop
        ),
      }));
    return { ...plan, detail: { ...plan.detail, trips } };
  };

  it("has the last time before it to the airport, and none on the way home", () => {
    const work = ask("04:20", { timetable: without("inbound") }).bus;
    expect([time(work?.mineAt), work?.approximate]).toEqual([
      at("04:30"),
      true,
    ]);
    const home = ask("14:10", {
      timetable: without("outbound"),
      way: "home",
    }).bus;
    expect(home?.mineAt).toBeNull();
    expect(time(home?.departsAt)).toBe(at("14:20"));
  });
});

describe("a cancelled bus", () => {
  const cancelled = board({
    buses: [liveBus({ scheduledAt: at("05:15"), tripId: 103 })],
    cancelled: [cancelledBus()],
    checkedAt: at("04:20"),
  });

  it("is named with its reason, and the one after it is next", () => {
    const answer = ask("04:20", { board: cancelled });
    expect(answer.cancelled).toMatchObject([
      { reason: "The bus has broken down." },
    ]);
    expect(time(answer.cancelled[0]?.at)).toBe(at("04:38"));
    expect(answer.bus?.tripId).toBe(103);
  });

  const known = [{ bus: cancelledBus(), stopId: PALM_ROW.id }];

  it("does not come back from the timetable when the signal goes", () => {
    const answer = ask("04:30", { board: cancelled, known });
    expect(answer.source).toBe("saved");
    expect(answer.bus?.tripId).toBe(103);
    expect(answer.cancelled).toHaveLength(1);
    expect(ask("05:00", { board: cancelled, known }).cancelled).toEqual([]);
  });

  it("stays away for another stop, and under the id of a newer timetable", () => {
    const elsewhere = [{ bus: cancelledBus({ tripId: 901 }), stopId: 1 }];
    const answer = ask("04:30", { known: elsewhere });
    expect(answer.bus?.tripId).toBe(103);
    expect(time(answer.cancelled[0]?.at)).toBe(at("04:38"));
  });

  it("runs again once a live answer no longer names it", () => {
    const answer = ask("04:20", {
      board: board({ buses: [liveBus()], checkedAt: at("04:20") }),
      known,
    });
    expect(answer.bus?.tripId).toBe(101);
    expect(answer.cancelled).toEqual([]);
  });

  it("home is named by when it leaves the airport, also without a timetable", () => {
    const home = board({
      buses: [],
      cancelled: [
        cancelledBus({
          departsAt: at("14:20"),
          direction: "outbound",
          scheduledAt: at("15:02"),
          tripId: 107,
        }),
      ],
      checkedAt: at("14:00"),
    });
    const known = ask("14:00", { board: home, way: "home" }).cancelled[0];
    expect(time(known?.at)).toBe(at("14:20"));
    const bare = ask("14:00", { board: home, timetable: null, way: "home" });
    expect(time(bare.cancelled[0]?.at)).toBe(at("14:20"));
  });
});

describe("last bus gone", () => {
  it("names the first of tomorrow and never an old time", () => {
    const answer = ask("22:45", {
      board: board({
        buses: [],
        checkedAt: at("22:45"),
        firstBusTomorrow: liveBus({
          departsAt: at("06:20", "2027-01-13"),
          direction: "outbound",
          scheduledAt: at("07:02", "2027-01-13"),
          serviceDate: "2027-01-13",
          tripId: 102,
        }),
      }),
      way: "home",
    });
    expect(answer.bus).toBeNull();
    expect(time(answer.lastLeft)).toBe(at("22:20"));
    expect(time(answer.tomorrow?.departsAt)).toBe(at("06:20", "2027-01-13"));
  });
});

describe("after midnight", () => {
  it("still shows last night's late bus", () => {
    const late = {
      ...(timetable().detail.trips[0] as ReturnType<
        typeof timetable
      >["detail"]["trips"][number]),
      departTime: "23:50",
      id: 300,
      stops: [
        {
          sequence: 1,
          stopId: 4,
          stopName: "Palm Row",
          time: "24:15",
          timepoint: true,
        },
      ],
    };
    const answer = ask("00:05", { timetable: timetable([late]) }, "2027-01-13");
    expect(answer.bus?.tripId).toBe(300);
    expect(time(answer.bus?.mineAt)).toBe(at("00:15", "2027-01-13"));
  });
});

describe("holiday", () => {
  const holiday = board({
    buses: [liveBus({ scheduledAt: at("05:45"), tripId: 105 })],
    checkedAt: at("04:20"),
    publicHoliday: true,
  });

  it("names the everyday bus that does not run", () => {
    const answer = ask("04:20", { board: holiday });
    expect(answer.holiday).toBe(true);
    expect(time(answer.notToday)).toBe(at("04:38"));
    expect(time(answer.bus?.mineAt)).toBe(at("05:45"));
  });

  it("stays a holiday when the signal goes", () => {
    const answer = ask("04:50", { board: holiday });
    expect(answer.source).toBe("saved");
    expect(time(answer.bus?.mineAt)).toBe(at("05:45"));
  });

  it("holds for the way home while that is still being asked", () => {
    const answer = ask("04:20", { otherBoard: holiday, way: "home" });
    expect(answer.holiday).toBe(true);
  });

  it("tomorrow gives the holiday's first bus", () => {
    const evening = board({
      buses: [],
      checkedAt: at("22:45"),
      publicHolidayTomorrow: true,
    });
    // Seen again later without signal: the answer is too old to be live.
    const answer = ask("22:50", { board: evening });
    expect(answer.holidayTomorrow).toBe(true);
    expect(time(answer.tomorrow?.mineAt)).toBe(at("05:45", "2027-01-13"));
  });

  it("is not guessed without an answer from the server", () => {
    expect(ask("04:20").holiday).toBeNull();
    expect(time(ask("04:20", {}, SUNDAY).bus?.mineAt)).toBe(
      at("05:45", SUNDAY)
    );
  });
});

describe("check-in", () => {
  it("opens while the bus is running, and from 15 minutes before a bus home", () => {
    const now = momentOn(TUESDAY, "04:27");
    const shown = (buses: Parameters<typeof board>[0]) =>
      ask("04:27", { board: board({ checkedAt: at("04:27"), ...buses }) }).bus;
    const seen = shown({ buses: [SEEN_BUS] });
    const waiting = shown({ buses: [liveBus()] });
    expect(seen && canCheckIn(seen, "work", now)).toBe(true);
    expect(waiting && canCheckIn(waiting, "work", now)).toBe(false);
    const home = ask("14:06", { way: "home" }).bus;
    expect(home && canCheckIn(home, "home", momentOn(TUESDAY, "14:06"))).toBe(
      true
    );
  });
});

describe("a check-in on a cancelled bus", () => {
  const checkIn = {
    arrivesAt: at("05:20"),
    day: TUESDAY,
    departsAt: at("04:10"),
    madeAt: at("04:27"),
    routeNumber: 2,
    runId: 11,
    tripId: 101,
    undoUntil: null,
    way: "work",
  } as const;
  const known = (over: Parameters<typeof cancelledBus>[0]) => [
    { bus: cancelledBus(over), stopId: PALM_ROW.id },
  ];

  it("is found, also under the id of a newer timetable", () => {
    expect(cancellationOf(checkIn, known({}))).not.toBeNull();
    expect(cancellationOf(checkIn, known({ tripId: 901 }))).not.toBeNull();
  });

  it("is not that of another bus of the route that leaves at the same time", () => {
    const beside = known({ runId: 12, tripId: 109 });
    expect(cancellationOf(checkIn, beside)).toBeNull();
    // Also before the server has taken the check-in and said which run it is.
    expect(cancellationOf({ ...checkIn, runId: null }, beside)).toBeNull();
    expect(
      cancellationOf({ ...checkIn, runId: null }, known({}))
    ).not.toBeNull();
  });

  it("is not taken for another bus", () => {
    for (const other of [
      { departsAt: at("04:47"), runId: 13, tripId: 103 },
      { runId: 14, serviceDate: SUNDAY },
    ]) {
      expect(cancellationOf(checkIn, known(other))).toBeNull();
    }
  });
});

describe("days with the same buses", () => {
  it("are named the way staff say them", () => {
    expect(
      dayGroups(timetable().catalogue).map((group) => group.label)
    ).toEqual(["Monday to Saturday", "Sunday and public holidays"]);
  });
});
