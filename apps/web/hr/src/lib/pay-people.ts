import type { EmployeePayProfilePublic } from "@barrelsgd/api-client";

/** Somebody in a list to choose from: with the number, because two people can share a name. */
export function personChoice(
  person: Pick<
    EmployeePayProfilePublic,
    "employee_name" | "employee_number" | "user_id"
  >
) {
  return {
    label: person.employee_number
      ? `${person.employee_name} (${person.employee_number})`
      : person.employee_name,
    value: person.user_id,
  };
}
