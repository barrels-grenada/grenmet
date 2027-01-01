import { describe, expect, it } from "vitest";
import {
  checkDailyStatusAnswers,
  checkStatusPick,
  statusPeople,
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

describe("statusPeople", () => {
  const rostered = (userId: string, more = {}) =>
    ({
      employee_name: `Name ${userId}`,
      personnel_status: "UNCONFIRMED",
      user_id: userId,
      ...more,
    }) as never;

  it("starts from the roster and the recorded times", () => {
    expect(
      statusPeople([rostered("a", { arrived_at: "2026-12-15T10:05:00Z" })], [])
    ).toEqual([
      {
        arrival: "06:05",
        departure: "",
        name: "Name a",
        notes: "",
        offRoster: false,
        status: "UNCONFIRMED",
        userId: "a",
      },
    ]);
  });

  it("keeps what was saved, also about somebody no longer rostered", () => {
    const saved = [
      { arrival_time: "07:00", personnel_status: "LATE", user_id: "a" },
      { employee_name: "Bo", personnel_status: "PRESENT", user_id: "b" },
    ] as never;
    expect(
      statusPeople(
        [rostered("a", { arrived_at: "2026-12-15T10:05:00Z" })],
        saved
      )
    ).toMatchObject([
      { arrival: "07:00", offRoster: false, status: "LATE", userId: "a" },
      { name: "Bo", offRoster: true, status: "PRESENT", userId: "b" },
    ]);
  });
});
