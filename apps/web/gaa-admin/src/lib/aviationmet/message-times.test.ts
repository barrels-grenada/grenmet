import { describe, expect, it } from "vitest";
import { timesFromMessage, timeWarning } from "./message-times";

const NOW = new Date("2026-12-24T11:55:00Z");

describe("timesFromMessage", () => {
  it("reads the observation time of a METAR or SPECI", () => {
    expect(
      timesFromMessage("METAR", "METAR TGPY 241200Z 09012KT 9999=", NOW)
    ).toEqual({ observed_at: "2026-12-24T12:00" });
    expect(timesFromMessage("SPECI", "speci cor tgpy 241137z", NOW)).toEqual({
      observed_at: "2026-12-24T11:37",
    });
    expect(timesFromMessage("METAR", "TGPY 241100Z", NOW)).toEqual({
      observed_at: "2026-12-24T11:00",
    });
  });

  it("never reads an old observation as one in the future", () => {
    expect(timesFromMessage("METAR", "METAR TGPY 251200Z", NOW)).toEqual({
      observed_at: "2026-11-25T12:00",
    });
    expect(
      timesFromMessage(
        "METAR",
        "METAR TGPY 311200Z",
        new Date("2027-03-02T10:00:00Z")
      )
    ).toEqual({ observed_at: "2027-01-31T12:00" });
  });

  it("reads issue and validity of a TAF, also over a new year and to 24Z", () => {
    expect(
      timesFromMessage("TAF", "TAF TGPY 241600Z 2418/2518 09012KT", NOW)
    ).toEqual({
      issued_at: "2026-12-24T16:00",
      valid_from: "2026-12-24T18:00",
      valid_to: "2026-12-25T18:00",
    });
    expect(
      timesFromMessage(
        "TAF",
        "TAF AMD TGPY 312200Z 0100/0124",
        new Date("2026-12-31T21:00:00Z")
      )
    ).toEqual({
      issued_at: "2026-12-31T22:00",
      valid_from: "2027-01-01T00:00",
      valid_to: "2027-01-02T00:00",
    });
  });

  it("reads a corrected report and a late amendment", () => {
    expect(timesFromMessage("METAR", "METAR CCA TGPY 241100Z", NOW)).toEqual({
      observed_at: "2026-12-24T11:00",
    });
    expect(
      timesFromMessage(
        "TAF",
        "TAF AMD TGPY 252100Z 2418/2524",
        new Date("2026-12-25T21:00:00Z")
      )
    ).toEqual({
      issued_at: "2026-12-25T21:00",
      valid_from: "2026-12-24T18:00",
      valid_to: "2026-12-26T00:00",
    });
  });

  it("never reads last month's TAF as tomorrow's", () => {
    expect(
      timesFromMessage(
        "TAF",
        "TAF TGPY 251600Z 2518/2618",
        new Date("2026-12-24T17:00:00Z")
      ).issued_at
    ).toBe("2026-11-25T16:00");
  });

  it("gives the issue time alone when the validity does not fit", () => {
    for (const period of ["", "2418/2418", "1018/1118", "2425/2518"]) {
      expect(
        timesFromMessage("TAF", `TAF TGPY 241600Z ${period}`, NOW)
      ).toEqual({ issued_at: "2026-12-24T16:00" });
    }
  });

  it("gives nothing for half a time, a wrong time or another message type", () => {
    for (const text of [
      "",
      "METAR TGPY 2412",
      "METAR TGPY 242500Z",
      "METAR TGPY 001200Z",
      "METAR TGPY NIL=",
      "TAF TGPY 241600Z 2418/2518",
    ]) {
      expect(timesFromMessage("METAR", text, NOW)).toEqual({});
    }
  });
});

describe("timeWarning", () => {
  const say = (
    key: Parameters<typeof timeWarning>[0],
    value: string,
    stated = {}
  ) => timeWarning(key, value, stated, NOW);

  it("tells the age of an old observation or issue, and that a TAF has ended", () => {
    expect(say("observed_at", "2026-12-24T10:00")).toBeNull();
    expect(say("observed_at", "2026-12-24T09:00")).toBe(
      "This observation is 2 hours old."
    );
    expect(say("observed_at", "2026-11-25T12:00:45")).toBe(
      "This observation is 28 days old."
    );
    expect(say("issued_at", "2026-12-24T10:00")).toBeNull();
    expect(say("issued_at", "2026-12-20T16:00")).toBe(
      "This issue time is 3 days old."
    );
    expect(say("valid_to", "2026-12-24T06:00")).toBe("This TAF has ended.");
    expect(say("valid_to", "2026-12-25T06:00")).toBeNull();
    expect(say("observed_at", "")).toBeNull();
  });

  it("tells when an observation is ahead of the clock", () => {
    expect(say("observed_at", "2026-12-24T12:00")).toBeNull();
    expect(say("observed_at", "2026-12-24T12:50")).toBe(
      "This observation is ahead of the time now."
    );
  });

  it("tells when an issue time or validity start is too far ahead", () => {
    expect(say("issued_at", "2026-12-24T16:00")).toBeNull();
    expect(say("issued_at", "2026-12-24T22:00")).toBe(
      "This issue time is 10 hours ahead."
    );
    expect(say("valid_from", "2026-12-24T18:00")).toBeNull();
    expect(say("valid_from", "2027-01-24T12:00")).toBe(
      "This validity start is 31 days ahead."
    );
  });

  it("tells when the message states another time, whatever the month", () => {
    const stated = { observed_at: "2026-12-24T11:00" };
    expect(say("observed_at", "2026-12-24T11:30", stated)).toBe(
      "The message says day 24, 11:00 UTC."
    );
    expect(say("observed_at", "2026-11-24T11:00:45", stated)).toBe(
      "This observation is 30 days old."
    );
  });
});
