import { describe, expect, it } from "vitest";
import { checkDailyStatusAnswers, checkStatusPick } from "./daily-status-state";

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
