import type { OrganisationStaffRow, StaffRecord } from "@barrelsgd/api-client";
import { expect, it } from "vitest";
import { gradeOptions, supervisorChoices } from "./staff-choices";

const row = (user_id: string, more = {}) =>
  ({
    account_active: true,
    department_id: "ops",
    employment_ready: true,
    employment_status: "ACTIVE",
    name: user_id,
    status: "active",
    user_id,
    ...more,
  }) as OrganisationStaffRow;
const ME = row("me") as StaffRecord;

it("offers only people the API takes as a supervisor", () => {
  expect(
    supervisorChoices(ME, [
      ME,
      row("Zoe"),
      row("Ann"),
      row("other", { department_id: "fin" }),
      row("incomplete", { employment_ready: false }),
      row("off", { account_active: false }),
      row("suspended", { employment_status: "INACTIVE" }),
      row("left", { status: "inactive" }),
    ]).map(({ name }) => name)
  ).toEqual(["Ann", "Zoe"]);
});

it("keeps the present supervisor in the list", () => {
  const member = { ...ME, supervisor_id: "old", supervisor_name: "Old Boss" };
  expect(supervisorChoices(member, [row("Ann")])[0]).toEqual({
    id: "old",
    name: "Old Boss (now)",
  });
});

it("names active grades with their department", () => {
  const grade = (id: string, department_id: string, is_active = true) =>
    ({ department_id, id, is_active, label: id }) as never;
  expect(
    gradeOptions(
      [grade("Two", "ops"), grade("One", "gone"), grade("Old", "ops", false)],
      [{ code: "ops", id: "ops", name: "Operations", organisation_id: "gaa" }]
    ).map(({ label }) => label)
  ).toEqual(["One", "Operations: Two"]);
});
