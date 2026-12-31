import type {
  DepartmentSetup,
  GradeSetup,
  OrganisationStaffRow,
  StaffRecord,
} from "@barrelsgd/api-client";

/** The active grades, each named with its department and in that order. */
export function gradeOptions(
  grades: readonly GradeSetup[],
  departments: readonly DepartmentSetup[]
): { id: string; label: string }[] {
  const names = new Map(departments.map((item) => [item.id, item.name]));
  return grades
    .filter((grade) => grade.is_active)
    .map((grade) => {
      const department = names.get(grade.department_id);
      return {
        id: grade.id,
        label: department ? `${department}: ${grade.label}` : grade.label,
      };
    })
    .sort((one, other) => one.label.localeCompare(other.label));
}

/**
 * Who can be the supervisor, as the API asks: somebody else of the same department,
 * at work now, with an account that works and complete HR details. The present one stays in the list,
 * so that saving something else does not take them away.
 */
export function supervisorChoices(
  member: StaffRecord,
  staff: readonly OrganisationStaffRow[]
): { id: string; name: string }[] {
  const choices = staff
    .filter(
      (person) =>
        person.user_id !== member.user_id &&
        person.department_id === member.department_id &&
        person.employment_ready &&
        person.account_active &&
        person.employment_status === "ACTIVE" &&
        person.status !== "inactive"
    )
    .map((person) => ({ id: person.user_id, name: person.name }))
    .sort((one, other) => one.name.localeCompare(other.name));
  const now = member.supervisor_id;
  if (now && !choices.some((person) => person.id === now)) {
    choices.unshift({
      id: now,
      name: `${member.supervisor_name ?? "Not on this staff list"} (now)`,
    });
  }
  return choices;
}
