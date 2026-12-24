import { describe, expect, it } from "vitest";
import {
  checkDailyStatusAnswers,
  checkStatusPick,
  likelyReport,
} from "./daily-status-state";

const RE_CALENDAR_DAY = /calendar day/u;
const RE_M__E_OR_N = /M, E or N/u;
const RE_ANSWER_EVERY_QUESTION = /Answer every question/u;
const RE_PERSONNEL = /personnel/u;
const RE_OPERATIONS = /operations/u;
const RE_EQUIPMENT = /equipment/u;
const RE_INCIDENT = /incident/u;

const ALL_YES = {
  affectedOperations: "No",
  affectedOperationsExplanation: "",
  allEquipmentOperational: "Yes",
  equipmentIssueReason: "",
  equipmentRemedyAction: "",
  incidentExplanation: "",
  incidentReportsSubmitted: "Yes",
  personnelExplanation: "",
  allPersonnelReportedOnTime: "Yes",
};

describe("checkStatusPick", () => {
  it("accepts a real day and M, E or N", () => {
    expect(checkStatusPick("2026-12-15", "M")).toBeNull();
    expect(checkStatusPick("2026-12-15", "N")).toBeNull();
  });
  it("refuses a bad day or shift", () => {
    expect(checkStatusPick("2026-02-30", "M")).toMatch(RE_CALENDAR_DAY);
    expect(checkStatusPick("", "M")).toMatch(RE_CALENDAR_DAY);
    expect(checkStatusPick("2026-12-15", "X")).toMatch(RE_M__E_OR_N);
  });
});

describe("checkDailyStatusAnswers", () => {
  it("accepts a fully answered report", () => {
    expect(checkDailyStatusAnswers(ALL_YES)).toBeNull();
  });
  it("needs every yes or no answered", () => {
    expect(
      checkDailyStatusAnswers({ ...ALL_YES, allEquipmentOperational: "" })
    ).toMatch(RE_ANSWER_EVERY_QUESTION);
  });
  it("needs the explanation that goes with a No", () => {
    expect(
      checkDailyStatusAnswers({
        ...ALL_YES,
        allPersonnelReportedOnTime: "No",
      })
    ).toMatch(RE_PERSONNEL);
    expect(
      checkDailyStatusAnswers({ ...ALL_YES, affectedOperations: "Yes" })
    ).toMatch(RE_OPERATIONS);
    expect(
      checkDailyStatusAnswers({ ...ALL_YES, allEquipmentOperational: "No" })
    ).toMatch(RE_EQUIPMENT);
    expect(
      checkDailyStatusAnswers({ ...ALL_YES, incidentReportsSubmitted: "No" })
    ).toMatch(RE_INCIDENT);
  });
  it("accepts explanations when given", () => {
    expect(
      checkDailyStatusAnswers({
        ...ALL_YES,
        allEquipmentOperational: "No",
        equipmentIssueReason: "Radar down",
        equipmentRemedyAction: "Engineer called",
      })
    ).toBeNull();
  });
});

describe("likelyReport", () => {
  const TODAY = "2026-12-24";
  const at = (byDay: Record<string, string>, hour: number) =>
    likelyReport(
      { byDay, end: "2027-02-22", start: "2026-11-24" },
      TODAY,
      hour
    );

  it("takes the person's own shift of the day", () => {
    expect(at({ [TODAY]: "M" }, 14)).toEqual({ date: TODAY, shift: "M" });
  });

  it("takes the night that just ended in the morning, not later", () => {
    const nights = { "2026-12-23": "N", [TODAY]: "N" };
    expect(at(nights, 6)).toEqual({ date: "2026-12-23", shift: "N" });
    expect(at(nights, 10)).toEqual({ date: TODAY, shift: "N" });
  });

  it("leaves the shift open when the roster does not say it", () => {
    expect(at({ [TODAY]: "D" }, 9).shift).toBe("");
    expect(likelyReport(null, TODAY, 9)).toEqual({ date: TODAY, shift: "" });
  });
});
