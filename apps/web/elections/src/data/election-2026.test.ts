import { describe, expect, it } from "vitest";
import resultsJson from "@/data/derived/results";
import type { ElectionCalendar } from "@/data/election-2026";
import {
  calendarFrom,
  candidateNote,
  candidateSource,
  currentHouse,
  daysUntil,
  declaredHouse,
  declaredResult,
  electionHeadline,
  electionPhase,
  electionStatus,
  grenadaDate,
  seatOutlook,
  slateSources,
  UPDATES_START,
  updateEvents,
} from "@/data/election-2026";
import campaignJson from "@/data/source/campaign.json";
import type { CampaignFile, ResultsFile } from "@/data/types";

const results = resultsJson as unknown as ResultsFile;
const campaign = campaignJson as unknown as CampaignFile;
const calendar = calendarFrom(campaign);
const awaiting: ElectionCalendar = {
  ...calendar,
  nominationDay: null,
  policePollingDay: null,
  pollingDay: null,
  writs: null,
};
const withPollingDay: ElectionCalendar = {
  ...awaiting,
  pollingDay: "2026-11-12",
};

describe("grenadaDate", () => {
  it("uses Grenada time (UTC−4), not UTC", () => {
    expect(grenadaDate(new Date("2026-10-04T02:00:00Z"))).toBe("2026-10-03");
    expect(grenadaDate(new Date("2026-10-04T05:00:00Z"))).toBe("2026-10-04");
  });
});

describe("calendarFrom", () => {
  it("records the dissolution and the three-month deadline field", () => {
    expect(calendar.dissolved).toBe("2026-10-02");
    expect(calendar.deadline).toBe("2027-01-02");
    expect(
      campaign.events.some(
        (e) => e.date === "2026-10-02" && e.src === "dissolution"
      )
    ).toBe(true);
    expect(campaign.sources.dissolution).toBeDefined();
    // Once polling day is set the three-month deadline is no longer an event.
    expect(campaign.events.some((e) => e.date === calendar.deadline)).toBe(
      false
    );
  });

  it("takes nomination and polling day from the gazetted notice of writs", () => {
    expect(calendar).toMatchObject({
      writs: "2026-10-02",
      nominationDay: "2026-10-15",
      pollingDay: "2026-11-05",
      policePollingDay: "2026-11-02",
    });
    for (const date of [calendar.nominationDay, calendar.pollingDay]) {
      expect(campaign.events.find((e) => e.date === date)?.src).toBe(
        "gazette47"
      );
    }
    expect(electionStatus(calendar, new Date("2026-10-03T16:00:00Z"))).toBe(
      "Grenada votes in 33 days"
    );
  });
});

describe("electionPhase", () => {
  it("waits for a date until polling day is set", () => {
    expect(electionPhase(awaiting, new Date("2026-10-02T12:00:00Z"))).toBe(
      "awaiting-date"
    );
  });

  it("moves through campaign, polling day and counting", () => {
    expect(
      electionPhase(withPollingDay, new Date("2026-11-01T12:00:00Z"))
    ).toBe("campaign");
    expect(
      electionPhase(withPollingDay, new Date("2026-11-12T12:00:00Z"))
    ).toBe("polling-day");
    expect(
      electionPhase(withPollingDay, new Date("2026-11-13T12:00:00Z"))
    ).toBe("counting");
  });
});

describe("declared phase", () => {
  const declaredCalendar = calendarFrom(campaign, results);

  it("is driven by results in the data, not by today's date", () => {
    expect(declaredCalendar.resultsDeclared).toBe(true);
    expect(calendar.resultsDeclared).toBe(false);
    for (const day of ["2026-10-02", "2026-11-05", "2030-01-01"]) {
      expect(
        electionPhase(declaredCalendar, new Date(`${day}T12:00:00Z`))
      ).toBe("declared");
    }
    expect(electionPhase(awaiting, new Date("2026-10-02T12:00:00Z"))).toBe(
      "awaiting-date"
    );
  });

  it("is not declared while any constituency is missing", () => {
    const partial = {
      ...results,
      results: {
        ...results.results,
        "2026": Object.fromEntries(
          Object.entries(results.results["2026"] ?? {}).filter(
            ([code]) => code !== "A"
          )
        ),
      },
    } as ResultsFile;
    expect(calendarFrom(campaign, partial).resultsDeclared).toBe(false);
  });

  it("words the status and headline without reference to today", () => {
    const early = new Date("2026-10-02T12:00:00Z");
    const late = new Date("2027-05-01T12:00:00Z");
    expect(electionStatus(declaredCalendar, early)).toBe(
      "Provisional results declared"
    );
    expect(electionStatus(declaredCalendar, late)).toBe(
      "Provisional results declared"
    );
    expect(electionHeadline(declaredCalendar, null)).toBe(
      "Grenada voted on 5 November 2026"
    );
  });

  it("keeps the declared headline even when polling day is unset", () => {
    const noDay = { ...declaredCalendar, pollingDay: null };
    expect(electionHeadline(noDay, null)).toBe(
      "Grenada’s 2026 general election: provisional results"
    );
    expect(
      electionHeadline(noDay, new Date("2026-10-05T12:00:00Z"))
    ).not.toContain("waits");
  });

  it("summarises seats per party and each winner's margin", () => {
    const declared = declaredResult(results, campaign);
    expect(declared?.seats).toEqual([
      ["NDC", 14],
      ["NNP", 1],
    ]);
    expect(declared?.winningParty).toBe("NDC");
    expect(declared?.turnout).toBe(0.634);
    expect(declared?.validVotes).toBe(61_317);
    expect(declared?.seatRows).toHaveLength(15);
    for (const row of declared?.seatRows ?? []) {
      expect(row.majority).toBe(row.winner.votes - (row.runnerUp?.votes ?? 0));
    }
    expect(declaredResult(results, campaign)?.seatRows[0]?.was.party).toBe(
      "NDC"
    );
  });

  it("leaves the House with the 2026 winners", () => {
    const declared = declaredResult(results, campaign);
    if (!declared) throw new Error("expected a declared result");
    const house = currentHouse(
      declaredHouse(seatOutlook(results, campaign), declared)
    );
    expect(house).toEqual({ NDC: 14, NNP: 1 });
  });
});

describe("electionStatus", () => {
  it("counts down to the announcement, then to polling day", () => {
    expect(daysUntil("2026-10-04", new Date("2026-10-02T12:00:00Z"))).toBe(2);
    expect(electionStatus(awaiting, new Date("2026-10-02T12:00:00Z"))).toBe(
      "Election date due 4 October 2026"
    );
    expect(electionStatus(awaiting, new Date("2026-10-04T12:00:00Z"))).toBe(
      "Election date due today"
    );
    expect(electionStatus(awaiting, new Date("2026-10-05T12:00:00Z"))).toBe(
      "Election date not yet announced"
    );
    expect(
      electionStatus(withPollingDay, new Date("2026-11-02T12:00:00Z"))
    ).toBe("Grenada votes in 10 days");
  });
});

describe("seatOutlook", () => {
  const seats = seatOutlook(results, campaign);

  it("has one row per constituency, named from the data", () => {
    expect(seats).toHaveLength(15);
    expect(seats.find((s) => s.code === "G")?.name).toBe("Town of St. George");
    expect(seats.find((s) => s.code === "J")?.name).toBe(
      "St. George North West"
    );
  });

  it("applies floor crossings since 2022", () => {
    const e = seats.find((s) => s.code === "E");
    expect(e?.winner2022.party).toBe("NNP");
    expect(e?.sitting).toMatchObject({
      name: "Delma Thomas",
      party: "NDC",
      was: "NNP",
    });
    expect(currentHouse(seats)).toEqual({ NDC: 10, NNP: 4, DPM: 1 });
  });

  it("lists named candidates with notes for uncertain ones", () => {
    const g = seats.find((s) => s.code === "G");
    expect(g?.candidates).toEqual([
      { name: "Claudette Joseph", party: "NDC" },
      { name: "Joel Troy Noel", party: "NNP" },
      { name: "Peter David", party: "DPM" },
    ]);
    // Named later in a commentary, so the NNP slot carries a ✱ note.
    const e = seats.find((s) => s.code === "E");
    expect(e?.candidates.some((c) => c.party === "NNP")).toBe(true);
    expect(e?.notes.NNP).toContain("Not yet confirmed");
  });
});

describe("candidate attribution", () => {
  it("uses a seat-specific source, then the party slate, then no source", () => {
    expect(candidateSource(campaign, "NDC", "D")).toBe("owner2oct");
    expect(candidateSource(campaign, "NNP", "G")).toBe("nnp14");
    expect(candidateSource(campaign, "unknown", "D")).toBeNull();
  });
  it("deduplicates sources shared by several candidates", () => {
    const sources = slateSources(campaign, "NDC");
    expect(sources.filter((source) => source === "owner2oct")).toHaveLength(1);
    expect(sources).toContain("gbn-ndc2");
    expect(slateSources(campaign, "unknown")).toEqual([]);
  });
  it("propagates Niecal Joseph and the owner confirmation to St. Andrew North East", () => {
    const seat = seatOutlook(results, campaign).find((s) => s.code === "D");
    expect(seat?.name).toBe("St. Andrew North East");
    expect(seat?.candidates).toContainEqual({
      name: "Niecal Joseph",
      party: "NDC",
    });
    expect(seat?.notes.NDC).toContain("Confirmed to us on 2 October");
    expect(candidateNote(campaign, "NDC", "D")).toBe(seat?.notes.NDC);
    expect(candidateNote(campaign, "NNP", "E")).toContain("Not yet confirmed");
    expect(candidateNote(campaign, "unknown", "D")).toBeUndefined();
  });
  it("resolves every declared candidate source to a recorded source", () => {
    for (const seat of seatOutlook(results, campaign)) {
      for (const candidate of seat.candidates) {
        const source = candidateSource(campaign, candidate.party, seat.code);
        expect(source).not.toBeNull();
        if (source) expect(campaign.sources[source]).toBeDefined();
      }
    }
  });
});

it.each([
  ["E", "Delma Thomas"],
  ["B", "David Andrew"],
  ["G", "Claudette Joseph"],
  ["H", "Ron Livingston Redhead"],
  ["M", "Kerryne James"],
  ["C", "Lennox Andrews"],
] as const)(
  "keeps the owner's NDC confirmation for constituency %s",
  (code, name) => {
    expect(campaign.candidates.NDC?.[code]).toBe(name);
    expect(candidateSource(campaign, "NDC", code)).toBe("owner2oct");
    expect(candidateNote(campaign, "NDC", code)).toContain("Confirmed to us");
  }
);

it("lists one named NDC candidate in every constituency", () => {
  const seats = seatOutlook(results, campaign);
  expect(seats).toHaveLength(15);
  for (const seat of seats)
    expect(
      seat.candidates.filter((candidate) => candidate.party === "NDC")
    ).toHaveLength(1);
});

describe("updateEvents", () => {
  it("starts on 18 September and keeps the later events in order", () => {
    const events = updateEvents(campaign);
    expect(events[0]?.date).toBe("2026-09-18");
    expect(events.every((e) => e.date >= UPDATES_START)).toBe(true);
    expect(events.some((e) => e.date === "2026-11-02")).toBe(true);
  });
});
