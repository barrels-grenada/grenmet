import { describe, expect, it } from "vitest";
import { momentOn } from "@/lib/clock";
import type { Mark } from "@/lib/run-state";
import {
  earlyWait,
  nextRun,
  stageOf,
  stillToday,
  stopsAhead,
  withMarks,
} from "@/lib/run-state";
import { at, driving, run, SECOND_RUN, TUESDAY } from "@/test/bus-data";

const mark = (
  step: Mark["step"],
  time: string,
  stopSequence: number | null = null
): Mark => ({ madeAt: at(time), runId: 11, step, stopSequence });

describe("a run with the driver's own marks", () => {
  it("moves on before the server has answered", () => {
    const waiting = [mark("start", "04:10"), mark("stop", "04:11", 1)];
    const shown = withMarks(run(), waiting);
    expect(stageOf(shown)).toBe("driving");
    expect(shown.startedAt).toBe(at("04:10"));
    expect(stopsAhead(shown)[0]?.stopName).toBe("Old Mill Junction");
  });

  it("keeps the time a mark was made, not the time it arrived", () => {
    const fromServer = driving({ 3: "04:55" });
    const shown = withMarks(fromServer, [], [mark("stop", "04:32", 3)]);
    expect(shown.stops[2]?.reachedAt).toBe(at("04:32"));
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
    const kept = stillToday([open, SECOND_RUN], "2027-01-13");
    expect(kept).toEqual([open]);
  });
});
