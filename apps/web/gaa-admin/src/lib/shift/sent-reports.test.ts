import type { SentReportPublic, ShiftReportsPage } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  lastTime,
  newestEntry,
  sendingOf,
  specisBetween,
  zulu,
} from "./sent-reports";

const HOUR = new Date("2026-12-24T18:00:00Z");
const NOTHING: ShiftReportsPage = {
  can_record: true,
  found: [],
  metar_answered: [
    { first: "2026-12-24T00:00:00Z", last: "2026-12-24T18:46:00Z" },
  ],
  sent: [],
  taf_answered: [],
};
const entry = (changes: Partial<SentReportPublic>): SentReportPublic => ({
  channel: "edis",
  created_at: "2026-12-24T18:04:00Z",
  created_by_name: null,
  for_at: "2026-12-24T18:00:00Z",
  id: "avs_1",
  kind: "METAR",
  replaces_id: null,
  sent_at: "2026-12-24T18:03:00Z",
  ...changes,
});
const metar = (reports: Partial<ShiftReportsPage>, now = "18:50") =>
  sendingOf(
    "METAR",
    HOUR,
    HOUR,
    { ...NOTHING, ...reports },
    new Date(`2026-12-24T${now}:00Z`)
  );
const found = (received_at: string | null) => ({
  for_at: "2026-12-24T18:00:00Z",
  found_at: "2026-12-24T18:16:00Z",
  kind: "METAR" as const,
  received_at,
  text: "METAR TGPY 241800Z",
  unreadable: null,
});

describe("where a report stands", () => {
  it("believes the public site before anything else", () => {
    const arrived = metar({
      found: [found("2026-12-24T18:04:00Z")],
      sent: [entry({ sent_at: null })],
    });
    expect(arrived).toEqual({ note: "Arrived 14:04", state: "issued" });
    expect(metar({ found: [found(null)] }).note).toBe("Seen outside 14:16");
    expect(metar({ found: [found("2026-12-24T18:31:00Z")] })).toEqual({
      doubt: "arrived-late",
      note: "Arrived late, 14:31",
      state: "issued",
    });
  });

  it("calls it late only when the site answered after the time allowed", () => {
    expect(metar({}).state).toBe("late");
    expect(
      metar({
        metar_answered: [
          { first: "2026-12-24T00:00:00Z", last: "2026-12-24T18:16:00Z" },
        ],
      }).state
    ).toBe("unknown");
    expect(metar({ metar_answered: [] }).state).toBe("unknown");
    expect(metar({ metar_answered: [] }, "18:10").state).toBe("not-started");
  });

  it("says nothing of a METAR that no answer reaches back to", () => {
    const answered = (first: string) => ({
      metar_answered: [{ first, last: "2026-12-27T00:00:00Z" }],
    });
    // An answer lists a day, so the first one after a silence decides.
    expect(metar(answered("2026-12-25T17:50:00Z")).state).toBe("late");
    expect(metar(answered("2026-12-25T18:10:00Z")).state).toBe("unknown");
  });

  it("asks to check what was recorded as sent and never arrived", () => {
    expect(metar({ sent: [entry({})] })).toEqual({
      note: "Sent 14:03, not seen outside",
      state: "check",
    });
    const early = metar({
      metar_answered: [
        { first: "2026-12-24T00:00:00Z", last: "2026-12-24T18:26:00Z" },
      ],
      sent: [entry({})],
    });
    expect(early).toEqual({ note: "Sent 14:03", state: "issued" });
  });

  it("does not take air traffic control for the world", () => {
    expect(metar({ sent: [entry({ channel: "atc" })] }).state).toBe("late");
  });

  it("counts the correction, not what it corrected", () => {
    const sent = [
      entry({}),
      entry({ id: "avs_2", replaces_id: "avs_1", sent_at: null }),
    ];
    expect(newestEntry(sent, "METAR", HOUR, "edis")?.id).toBe("avs_2");
    expect(metar({ sent }).state).toBe("late");
  });
});

describe("a TAF, of which the site shows only the newest", () => {
  const due = new Date("2026-12-24T16:00:00Z");
  const day = (clock: string) => `2026-12-24T${clock}:00Z`;
  const taf = (answered: [string, string][], sent: SentReportPublic[] = []) =>
    sendingOf(
      "TAF",
      HOUR,
      due,
      {
        ...NOTHING,
        sent,
        taf_answered: answered.map(([first, last]) => ({
          first: day(first),
          last: day(last),
        })),
      },
      new Date(day("22:50"))
    );

  it("is late only when somebody could have seen it", () => {
    expect(taf([["03:00", "22:46"]]).state).toBe("late");
    expect(taf([["19:00", "22:46"]]).state).toBe("late");
    // The site was silent until the next TAF had taken its place.
    expect(taf([["22:10", "22:46"]]).state).toBe("unknown");
    expect(taf([]).state).toBe("unknown");
    // A later silence does not take back what was seen before.
    expect(
      taf([
        ["03:00", "21:56"],
        ["22:40", "22:46"],
      ]).state
    ).toBe("late");
  });

  it("does not doubt an entry that nobody could check", () => {
    const sent = [
      entry({ for_at: day("18:00"), kind: "TAF", sent_at: day("15:50") }),
    ];
    expect(taf([["22:30", "22:46"]], sent)).toEqual({
      doubt: "unchecked",
      note: "Sent 11:50, could not be checked",
      state: "issued",
    });
    expect(taf([["03:00", "22:46"]], sent).state).toBe("check");
  });
});

it("asks to check a TAF that others cannot read, until it is corrected", () => {
  const taf = (unreadable: string | null) => ({
    for_at: "2026-12-24T18:00:00Z",
    found_at: "2026-12-24T16:16:00Z",
    kind: "TAF" as const,
    received_at: "2026-12-24T16:08:48Z",
    text: "TAF TGPY 241600Z 2418/2518",
    unreadable,
  });
  const due = new Date("2026-12-24T16:00:00Z");
  const stands = (tafs: ReturnType<typeof taf>[]) =>
    sendingOf("TAF", HOUR, due, { ...NOTHING, found: tafs }, HOUR);
  expect(stands([taf("2500/ 2502")])).toEqual({
    note: 'Arrived, but others cannot read "2500/ 2502"',
    state: "check",
  });
  expect(stands([taf("2500/ 2502"), taf(null)])).toEqual({
    note: "Arrived 12:08",
    state: "issued",
  });
});

it("does not call a report late that was seen only in a changed version", () => {
  const amended = {
    for_at: "2026-12-24T18:00:00Z",
    found_at: "2026-12-24T17:36:00Z",
    kind: "TAF" as const,
    received_at: "2026-12-24T17:33:00Z",
    text: "TAF AMD TGPY 241730Z 2418/2518 12010KT 9999",
    unreadable: null,
  };
  const due = new Date("2026-12-24T16:00:00Z");
  expect(
    sendingOf("TAF", HOUR, due, { ...NOTHING, found: [amended] }, HOUR)
  ).toEqual({
    note: "Changed version seen outside, 13:33",
    state: "issued",
  });
  const corrected = {
    ...found("2026-12-24T18:40:00Z"),
    text: "METAR COR TGPY 241800Z",
  };
  expect(metar({ found: [corrected] }).doubt).toBeUndefined();
});

it("gives a SPECI half an hour to arrive", () => {
  const at = new Date("2026-12-24T18:23:00Z");
  const sent = [
    entry({ channel: "atc", for_at: "2026-12-24T18:23:00Z", kind: "SPECI" }),
  ];
  const state = (last: string) =>
    sendingOf(
      "SPECI",
      at,
      at,
      {
        ...NOTHING,
        metar_answered: [{ first: "2026-12-24T00:00:00Z", last }],
        sent,
      },
      new Date(last)
    ).state;
  expect(state("2026-12-24T18:46:00Z")).toBe("not-started");
  expect(state("2026-12-24T18:56:00Z")).toBe("late");
});

it("forgets a SPECI whose time was typed wrong and taken back", () => {
  const speci = entry({ for_at: "2026-12-24T18:23:00Z", kind: "SPECI" });
  const between = (sent: SentReportPublic[]) =>
    specisBetween(
      { ...NOTHING, sent },
      HOUR,
      new Date("2026-12-24T20:00:00Z")
    ).map(zulu);
  expect(between([speci])).toEqual(["1823Z"]);
  expect(
    between([
      speci,
      { ...speci, id: "avs_2", replaces_id: "avs_1", sent_at: null },
    ])
  ).toEqual([]);
});

it("reads a clock time as the last time it was so in Grenada", () => {
  const now = new Date("2026-12-24T04:10:00Z"); // 00:10
  expect(lastTime("00:05", now)?.toISOString()).toBe(
    "2026-12-24T04:05:00.000Z"
  );
  expect(lastTime("23:50", now)?.toISOString()).toBe(
    "2026-12-24T03:50:00.000Z"
  );
  expect(lastTime("00:12", now)?.toISOString()).toBe(
    "2026-12-24T04:12:00.000Z"
  );
  expect(lastTime("7:5", now)).toBeNull();
  expect(zulu(new Date("2026-12-24T18:23:00Z"))).toBe("1823Z");
});
