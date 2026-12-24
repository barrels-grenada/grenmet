import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clockWarning,
  dayOf,
  dayText,
  momentOn,
  noteServerTime,
  savedText,
  timeNow,
  timeText,
} from "@/lib/clock";

const NBSP = "\u00A0";

afterEach(() => {
  vi.useRealTimers();
  noteServerTime(new Date().toISOString());
});

describe("Grenada time", () => {
  it("reads a moment in Grenada, whatever the phone is set to", () => {
    // 08:38 UTC is 4:38 in Grenada. Nothing here asks the phone for its zone.
    expect(timeText("2027-01-12T08:38:00Z")).toBe(`4:38${NBSP}am`);
    expect(timeText("2027-01-12T16:10:00Z")).toBe(`12:10${NBSP}pm`);
    expect(timeText("2027-01-12T04:05:00Z")).toBe(`12:05${NBSP}am`);
  });

  it("changes the day at Grenada's midnight, not at UTC's", () => {
    expect(dayOf(new Date("2027-01-13T03:59:00Z"))).toBe("2027-01-12");
    expect(dayOf(new Date("2027-01-13T04:00:00Z"))).toBe("2027-01-13");
    expect(dayText("2027-01-12")).toBe("Tuesday 12 January");
  });

  it("puts a service time after 24:00 on the next morning", () => {
    expect(momentOn("2027-01-12", "24:15").toISOString()).toBe(
      "2027-01-13T04:15:00.000Z"
    );
  });

  it("says when something was saved", () => {
    const now = momentOn("2027-01-12", "04:29");
    const saved = (day: string) =>
      savedText(momentOn(day, "18:10").toISOString(), now);
    expect(saved("2027-01-11")).toBe(`yesterday at 6:10${NBSP}pm`);
    expect(saved("2027-01-10")).toBe(`on Sunday 10 January at 6:10${NBSP}pm`);
  });
});

describe("a wrong phone clock", () => {
  it("is corrected by the server's time and named", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(momentOn("2027-01-12", "07:35"));
    noteServerTime(momentOn("2027-01-12", "04:35").toISOString());
    expect(timeNow()).toEqual(momentOn("2027-01-12", "04:35"));
    expect(clockWarning()).toContain("clock is wrong");
  });

  it("is not suspected for the seconds an answer takes", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const phone = momentOn("2027-01-12", "04:35");
    vi.setSystemTime(phone);
    noteServerTime(new Date(phone.getTime() - 20_000).toISOString());
    expect(timeNow()).toEqual(phone);
    expect(clockWarning()).toBeNull();
  });
});
