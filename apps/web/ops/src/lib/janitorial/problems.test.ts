import { describe, expect, it } from "vitest";
import {
  handledFor,
  isPartial,
  newProblems,
  pageParam,
  photoCount,
  problemCount,
  problemStatusParam,
  problemsHref,
  problemTime,
  reporterName,
  seenAt,
  toProblemViews,
} from "./problems";
import {
  handledProblem,
  lateProblem,
  openProblem,
  staffList,
  terminal,
} from "./test-fixtures";

const NBSP = "\u00A0";
const NOW = "2027-01-12T13:48:00Z"; // Tuesday 9:48 am in Grenada

describe("problemTime", () => {
  it.each([
    ["the clock alone today", "2027-01-12T13:12:00Z", `9:12${NBSP}am`],
    [
      "yesterday by name, across the Grenada midnight",
      "2027-01-12T03:59:00Z",
      `Yesterday, 11:59${NBSP}pm`,
    ],
    [
      "the day before that",
      "2027-01-11T03:00:00Z",
      `Sun 10 Jan, 11:00${NBSP}pm`,
    ],
    [
      "the year of an older one",
      "2026-12-23T14:05:00Z",
      `Wed 23 Dec 2026, 10:05${NBSP}am`,
    ],
  ])("shows %s", (_case, iso, text) => {
    expect(problemTime(iso, NOW)).toBe(text);
  });
});

describe("reporterName", () => {
  it.each([
    ["the cleaner's name", {}, "Maria Joseph"],
    ["a cleaner who left the list", { reporterStaffId: null }, "a cleaner"],
    [
      "a visitor who used the label",
      { reporterStaffId: null, source: "public" as const },
      "a visitor",
    ],
  ])("gives %s", (_case, change, name) => {
    expect(reporterName({ ...openProblem, ...change }, staffList.staff)).toBe(
      name
    );
  });
});

describe("toProblemViews", () => {
  it("adds the names and never a staff record", () => {
    const [view] = toProblemViews([openProblem], [terminal], staffList.staff);
    expect(view).toEqual({
      ...openProblem,
      buildingName: "Air Terminal Building (ATB)",
      reporter: "Maria Joseph",
    });
  });
});

describe("URL parameters", () => {
  it.each([
    [undefined, "open"],
    ["resolved", "resolved"],
    ["anything", "open"],
    [["resolved", "open"], "open"],
  ])("reads status %s as %s", (value, status) => {
    expect(problemStatusParam(value)).toBe(status);
  });

  it.each([
    [undefined, 1],
    ["3", 3],
    ["0", 1],
    ["-2", 1],
    ["1.5", 1],
    ["x", 1],
    ["2001", 2001],
    ["2002", 1],
  ])("reads page %s as %s", (value, page) => {
    expect(pageParam(value, 50)).toBe(page);
  });
});

describe("problemsHref", () => {
  it.each([
    ["the new ones", { status: "open" as const }, "/janitor/problems"],
    [
      "one report on a later page of the sorted ones",
      { page: 2, problem: "abc", status: "resolved" as const },
      "/janitor/problems?status=resolved&page=2&problem=abc",
    ],
  ])("links to %s", (_case, target, href) => {
    expect(problemsHref(target)).toBe(href);
  });
});

describe("problemCount", () => {
  it("claims an exact number only for the whole list", () => {
    expect(problemCount(12, false)).toBe("12");
    expect(problemCount(12, true)).toBe("12 or more");
  });

  it("takes a list as full as the API gives for a part", () => {
    expect(isPartial(Array.from({ length: 199 }))).toBe(false);
    expect(isPartial(Array.from({ length: 200 }))).toBe(true);
  });
});

describe("seenAt", () => {
  it.each([
    ["nothing for a report that came at once", openProblem.scannedAt, null],
    [
      "the clock for one of today",
      lateProblem.scannedAt,
      `seen at 8:40${NBSP}am`,
    ],
    [
      "yesterday by name",
      "2027-01-12T03:59:00Z",
      `seen yesterday, 11:59${NBSP}pm`,
    ],
    [
      "the day before that",
      "2027-01-11T03:00:00Z",
      `seen Sun 10 Jan, 11:00${NBSP}pm`,
    ],
  ])("says %s", (_case, scannedAt, words) => {
    expect(seenAt({ scannedAt }, NOW)).toBe(words);
  });
});

describe("newProblems", () => {
  it("leaves out what somebody has in hand", () => {
    expect(newProblems([openProblem, handledProblem])).toEqual([openProblem]);
  });
});

describe("handledFor", () => {
  it.each([
    ["2027-01-12T13:30:00Z", "18 min"],
    ["2027-01-12T12:19:00Z", "1 h 29 min"],
    ["2027-01-09T13:00:00Z", "3 days"],
    ["2027-01-12T13:49:00Z", "0 min"],
  ])("says how long since %s", (since, words) => {
    expect(handledFor(since, NOW)).toBe(words);
  });
});

describe("photoCount", () => {
  it("counts photos in words", () => {
    const [photo] = openProblem.photos;
    if (!photo) throw new Error("the fixture has a photo");
    expect(photoCount({ ...openProblem, photos: [] })).toBeNull();
    expect(photoCount({ ...openProblem, photos: [photo] })).toBe("1 photo");
    expect(photoCount(openProblem)).toBe("2 photos");
  });
});
