import type { JobRole, JobRolesPlan } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  alwaysAsked,
  confirmedMessage,
  parseConfirmForm,
  parseJobForm,
  splitPlan,
} from "./job-roles-form";

const role = (role_id: string, more: Partial<JobRole> = {}): JobRole => ({
  ask_first: false,
  high_risk: false,
  name: role_id,
  reach: "department",
  role_id,
  ...more,
});

function form(entries: [string, string][]) {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

describe("parseJobForm", () => {
  it("takes the ticked roles and, for those alone, who decides", () => {
    expect(
      parseJobForm(
        form([
          ["role", "a"],
          ["role", "b"],
          ["ask", "b"],
          // Left ticked behind a role that was unticked.
          ["ask", "c"],
          ["includes", "JUNIOR"],
          ["member", "taf-author"],
          ["revision", "r1"],
        ])
      )
    ).toEqual({
      includes_grade_ids: ["JUNIOR"],
      membership_role_keys: ["taf-author"],
      revision: "r1",
      roles: [
        { ask_first: false, role_id: "a" },
        { ask_first: true, role_id: "b" },
      ],
    });
  });
});

describe("parseConfirmForm", () => {
  it("names each role once", () => {
    expect(
      parseConfirmForm(
        form([
          ["add", "a"],
          ["add", "a"],
          ["remove", "x"],
          ["grade", "SENIOR"],
          ["revision", "r1"],
        ])
      )
    ).toEqual({
      add_role_ids: ["a"],
      grade_id: "SENIOR",
      remove_assignment_ids: ["x"],
      revision: "r1",
    });
  });
});

describe("splitPlan", () => {
  it("keeps a role apart that is asked first, unless it replaces a wider one", () => {
    const plan = {
      add: [
        role("usual"),
        role("risky", { ask_first: true, high_risk: true }),
        role("narrower", { ask_first: true }),
      ],
      remove: [{ ...role("narrower"), assignment_id: "x" }],
    } as JobRolesPlan;
    const { separate, usual } = splitPlan(plan);
    expect(usual.map((item) => item.role_id)).toEqual(["usual", "narrower"]);
    expect(separate.map((item) => item.role_id)).toEqual(["risky"]);
  });
});

it("always asks for a high-risk role and for one that works more widely", () => {
  expect(alwaysAsked(role("a"))).toBe(false);
  expect(alwaysAsked(role("a", { high_risk: true }))).toBe(true);
  expect(alwaysAsked(role("a", { wider_than_department: true }))).toBe(true);
});

it("says what was given and what was taken away", () => {
  expect(confirmedMessage(["Observer"], ["Clerk", "Driver"])).toBe(
    "Saved: given Observer; taken away Clerk, Driver."
  );
  expect(confirmedMessage([], [])).toBe("Nothing changed.");
});
