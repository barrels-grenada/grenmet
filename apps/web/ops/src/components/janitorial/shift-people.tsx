import type { JanitorialOverviewPerson } from "@barrelsgd/api-client";
import { personName, when } from "@/lib/janitorial/today";

/** Who is set for the shift, and where each was heard from last. */
export function ShiftPeople({
  now,
  people,
}: {
  now: string;
  people: JanitorialOverviewPerson[];
}) {
  return (
    <ul className="divide-border divide-y text-sm">
      {people.map((person) => {
        const name = personName(person);
        return (
          <li className="py-2" key={person.staffId}>
            <p className="font-medium break-words">
              {name.charAt(0).toUpperCase() + name.slice(1)}
            </p>
            <p className="break-words tabular-nums">
              {person.lastScanAt
                ? `Last scan: ${person.lastScanArea ?? "another building"}, ${when(person.lastScanAt, now)}`
                : "No scan on this shift yet"}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
