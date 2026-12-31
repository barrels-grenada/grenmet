import type { StaffSetup } from "@barrelsgd/api-client";

export type ChartPerson = Pick<
  StaffSetup,
  "department_id" | "name" | "supervisor_id" | "user_id"
>;

export interface ChartRow {
  depth: number;
  issue?: string;
  person: ChartPerson;
}

/**
 * Who reports to whom, as a flat list in reading order. Flat, so that a loop or a very
 * deep chain cannot break the page; somebody in a loop is listed once, with the reason.
 */
export function chartRows(staff: readonly ChartPerson[]): ChartRow[] {
  const people = new Map(staff.map((person) => [person.user_id, person]));
  const team = Map.groupBy(staff, (person) => person.supervisor_id ?? "");
  const rows: ChartRow[] = [];
  const listed = new Set<string>();

  function list(from: ChartPerson, issue?: string) {
    const waiting: ChartRow[] = [{ depth: 0, issue, person: from }];
    for (let row = waiting.pop(); row; row = waiting.pop()) {
      const { depth, person } = row;
      if (listed.has(person.user_id)) {
        continue;
      }
      listed.add(person.user_id);
      rows.push(row);
      for (const member of (team.get(person.user_id) ?? []).toReversed()) {
        waiting.push({ depth: depth + 1, person: member });
      }
    }
  }

  for (const person of staff) {
    if (!person.supervisor_id) {
      list(person, "No supervisor yet");
    } else if (!people.has(person.supervisor_id)) {
      list(person, "Their supervisor is not on this staff list");
    }
  }
  // Whoever is left reports to somebody in a loop.
  for (const person of staff) {
    let top = person;
    const chain = new Set<string>();
    while (!(listed.has(person.user_id) || chain.has(top.user_id))) {
      chain.add(top.user_id);
      top = people.get(top.supervisor_id ?? "") ?? top;
    }
    list(top, "They report to each other in a circle. Change one supervisor");
  }
  return rows;
}
