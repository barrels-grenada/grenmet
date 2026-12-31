import { describe, expect, it } from "vitest";
import { momentOn } from "@/lib/clock";
import type { WaitingMark } from "@/lib/run-state";
import {
  canReopen,
  earlyWait,
  endOf,
  nextRun,
  stageOf,
  startOf,
  stillToday,
  stopsAhead,
  undoableStop,
  withMarks,
} from "@/lib/run-state";
import { at, driving, run, SECOND_RUN, TUESDAY } from "@/test/bus-data";

const mark = (
  step: WaitingMark["step"],
  time: string,
  stopSequence: number | null = null,
  over: Partial<WaitingMark> = {}
): WaitingMark => ({
  key: `${step} ${time}`,
  madeAt: at(time),
  runId: 11,
  step,
  // In the made-up run a stop's id is its place.
  stopId: stopSequence,
  stopSequence,
  ...over,
});

describe("a run with the driver's own marks", () => {
  it("moves on before the server has answered", () => {
    const waiting = [mark("start", "04:10"), mark("stop", "04:11", 1)];
    const shown = withMarks(run(), waiting);
    expect(stageOf(shown)).toBe("driving");
    expect(shown.startedAt).toBe(at("04:10"));
    expect(stopsAhead(shown)[0]?.stopName).toBe("Old Mill Junction");
  });

  it("does not show a waiting mark on another stop that took its place", () => {
    const old = run();
    const [first, second, ...others] = old.stops;
    if (!(first && second)) {
      throw new Error("the made-up run has six stops");
    }
    const corrected = run({
      stops: [
        first,
        { ...second, stopId: 99, stopName: "New Stop" },
        ...others,
      ],
    });
    const waiting = [mark("stop", "04:25", 2)];
    expect(withMarks(old, waiting).stops[1]?.reachedAt).toBe(at("04:25"));
    expect(withMarks(corrected, waiting).stops[1]?.reachedAt).toBeNull();
  });

  it("names a start and an end by when they were pressed, else by the server", () => {
    const sentLate = driving(
      { 6: "05:21" },
      {
        endedAt: at("05:40"),
        endedPressedAt: at("05:23"),
        startedAt: at("04:19"),
        startedPressedAt: at("04:10"),
        status: "ended",
      }
    );
    expect(startOf(sentLate)).toBe(at("04:10"));
    expect(endOf(sentLate)).toBe(at("05:23"));
    expect(endOf({ ...sentLate, endedPressedAt: null })).toBe(at("05:40"));
    expect(endOf(withMarks(sentLate, [mark("reopen", "05:24")]))).toBeNull();
  });

  it("takes a waiting mark back, however long it has waited", () => {
    const stop = mark("stop", "04:25", 2);
    const marked = withMarks(driving({ 1: "04:11" }), [stop]);
    const later = momentOn(TUESDAY, "06:00");
    expect(undoableStop(marked, later)?.sequence).toBe(2);
    const back = withMarks(driving({ 1: "04:11" }), [
      stop,
      mark("undo", "04:26", 2),
    ]);
    expect(stopsAhead(back)[0]?.sequence).toBe(2);
    expect(undoableStop(back, later)).toBeNull();
  });

  it("takes a mark the server has back only until the server's time", () => {
    const marked = driving(
      { 1: "04:11" },
      { undoStopSequence: 1, undoStopUntil: at("04:16") }
    );
    expect(undoableStop(marked, momentOn(TUESDAY, "04:16"))?.sequence).toBe(1);
    expect(undoableStop(marked, momentOn(TUESDAY, "04:17"))).toBeNull();
  });

  it("names the waiting mark that an undo or a reopen would take back", () => {
    const marked = withMarks(run(), [
      mark("stop", "04:11", 1),
      mark("end", "04:12"),
    ]);
    expect(marked.undoStopKey).toBe("stop 04:11");
    expect(marked.reopenKey).toBe("end 04:12");
  });

  it("leaves a mark that the waiting correction was not made on", () => {
    const marked = driving(
      { 1: "04:11" },
      {
        endedAt: at("04:14"),
        reopenKey: "end two",
        reopenUntil: at("04:19"),
        status: "ended",
        undoStopKey: "stop two",
        undoStopSequence: 1,
        undoStopUntil: at("04:18"),
      }
    );
    const corrected = (stop: string, end: string) =>
      withMarks(marked, [
        mark("undo", "04:12", 1, { corrects: stop }),
        mark("reopen", "04:12", null, { corrects: end }),
      ]);
    expect(corrected("stop one", "end one")).toEqual(marked);
    const open = corrected("stop two", "end two");
    expect(open.stops[0]?.reachedAt).toBeNull();
    expect(open.endedAt).toBeNull();
    expect([open.undoStopKey, open.reopenKey]).toEqual([null, null]);
  });

  it("leaves the mark that a stop has until that mark is taken back", () => {
    const marked = driving(
      { 1: "04:11" },
      {
        undoStopKey: "from the other phone",
        undoStopSequence: 1,
        undoStopUntil: at("04:16"),
      }
    );
    const second = mark("stop", "04:13", 1);
    expect(withMarks(marked, [second])).toEqual(marked);
    // An undo of the mark that changed nothing changes nothing either.
    const own = mark("undo", "04:14", 1, { corrects: second.key });
    expect(withMarks(marked, [second, own])).toEqual(marked);
    const again = withMarks(marked, [mark("undo", "04:12", 1), second]);
    expect(again.stops[0]?.reachedAt).toBe(at("04:13"));
    expect(again.undoStopKey).toBe(second.key);
  });

  it("offers no undo of a waiting mark whose stop is gone", () => {
    const shown = withMarks(driving({ 1: "04:11" }), [
      mark("stop", "04:25", 1, { stopId: 99 }),
    ]);
    expect(undoableStop(shown, momentOn(TUESDAY, "04:26"))).toBeNull();
  });

  it("opens an ended run again where it was", () => {
    const ended = driving(
      { 4: "04:39" },
      { endedAt: at("04:40"), reopenUntil: at("04:45"), status: "ended" }
    );
    expect(canReopen(ended, momentOn(TUESDAY, "04:44"))).toBe(true);
    expect(canReopen(ended, momentOn(TUESDAY, "04:46"))).toBe(false);
    const open = withMarks(ended, [mark("reopen", "04:41")]);
    expect(stageOf(open)).toBe("driving");
    expect(stopsAhead(open)[0]?.sequence).toBe(5);
  });

  it("never moves a run Transport has cancelled", () => {
    const cancelled = run({ cancelReason: "No bus.", status: "cancelled" });
    expect(withMarks(cancelled, [mark("start", "04:10")])).toEqual(cancelled);
    expect(stageOf(cancelled)).toBe("cancelled");
    expect(nextRun([cancelled, SECOND_RUN])?.tripId).toBe(102);
  });

  it("leaves stops driven past without a time", () => {
    const shown = withMarks(driving({ 2: "04:25" }), [
      mark("stop", "04:52", 5),
    ]);
    expect(shown.stops[2]?.reachedAt).toBeNull();
    expect(stopsAhead(shown).map((stop) => stop.sequence)).toEqual([6]);
  });

  it("asks for the end after the last stop, and only then", () => {
    expect(stageOf(driving({ 5: "04:52" }))).toBe("driving");
    expect(stageOf(driving({ 6: "05:21" }))).toBe("last-stop");
  });
});

describe("early at a stop", () => {
  it("waits at a stop with a fixed time until that time", () => {
    const early = driving({ 4: "04:35" });
    expect(earlyWait(early, momentOn(TUESDAY, "04:35"))).toMatchObject({
      minutesEarly: 3,
      until: at("04:38"),
    });
    expect(earlyWait(early, momentOn(TUESDAY, "04:38"))).toBeNull();
  });

  it("never holds the bus at a stop with an about time, or when it is late", () => {
    const now = momentOn(TUESDAY, "04:26");
    expect(earlyWait(driving({ 3: "04:26" }), now)).toBeNull();
    expect(earlyWait(driving({ 2: "04:25" }), now)).toBeNull();
  });
});

describe("the day's runs", () => {
  it("puts the run under way before one that has not started", () => {
    const night = driving({ 1: "04:11" }, { runId: 9, tripId: 90 });
    expect(nextRun([run(), night])?.tripId).toBe(90);
    expect(nextRun([run({ status: "ended" }), SECOND_RUN])?.tripId).toBe(102);
  });

  it("keeps last night's open run after midnight and drops the rest", () => {
    const open = driving({ 1: "04:11" });
    const kept = stillToday(
      [open, SECOND_RUN],
      momentOn("2027-01-13", "00:10")
    );
    expect(kept).toEqual([open]);
  });

  it("keeps last night's late run, and Reopen, as long as the server does", () => {
    const night = {
      arrivesAt: at("00:30", "2027-01-13"),
      departsAt: at("23:20"),
      stops: [],
    };
    const due = run(night);
    const ended = run({
      ...night,
      endedAt: at("00:20", "2027-01-13"),
      reopenUntil: at("00:25", "2027-01-13"),
      status: "ended",
    });
    const shown = (time: string, day = "2027-01-13") =>
      stillToday([due, ended], momentOn(day, time));
    expect(shown("00:24")).toEqual([due, ended]);
    expect(shown("00:26")).toEqual([due]);
    expect(shown("02:29")).toEqual([due]);
    expect(shown("02:31")).toEqual([]);
    expect(shown("00:24", "2027-01-14")).toEqual([]);
  });
});
