import type { RosterCalendarEntry } from "@barrelsgd/api-client";
import { dayHeading, eachDate, shiftTimes } from "@/lib/roster-format";

const AVAILABILITY_WORDS: Record<string, string> = {
  ABSENT: "Absent",
  LEAVE: "Leave",
  PARTIAL_ABSENCE: "Part absent",
};

function personName(entry: RosterCalendarEntry): string {
  return entry.roster_name?.trim() || entry.display_name;
}

/**
 * A person-by-day roster for one window, read only. Rows are people, columns
 * are days; each cell holds the shift code, with leave or absence in words
 * (never colour alone). A legend below spells out every code on show.
 * Editing and publishing (#3845) hang off the page, not this grid.
 */
export function RosterGrid({
  caption,
  entries,
  start,
  end,
}: {
  caption: string;
  entries: RosterCalendarEntry[];
  start: string;
  end: string;
}) {
  const dates = eachDate(start, end);
  const people = new Map<
    string,
    { name: string; days: Map<string, RosterCalendarEntry[]> }
  >();
  for (const entry of entries) {
    const person = people.get(entry.user_id) ?? {
      name: personName(entry),
      days: new Map<string, RosterCalendarEntry[]>(),
    };
    const day = person.days.get(entry.assignment_date) ?? [];
    day.push(entry);
    person.days.set(entry.assignment_date, day);
    people.set(entry.user_id, person);
  }
  const rows = [...people.entries()].sort(([, a], [, b]) =>
    a.name.localeCompare(b.name, "en-GB")
  );

  return (
    <div className="space-y-4">
      <section
        aria-label={`${caption} (scrolls sideways)`}
        className="overflow-x-auto rounded-lg border"
      >
        <table className="w-full min-w-max border-collapse text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b">
              <th
                className="bg-background sticky left-0 px-3 py-2 text-left font-medium"
                scope="col"
              >
                Person
              </th>
              {dates.map((date) => {
                const heading = dayHeading(date);
                return (
                  <th
                    className="px-2 py-2 text-center font-medium"
                    key={date}
                    scope="col"
                  >
                    <span className="block">{heading.weekday}</span>
                    <span className="text-muted-foreground block text-xs font-normal">
                      {heading.day}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(([userId, person]) => (
              <tr className="border-b last:border-b-0" key={userId}>
                <th
                  className="bg-background sticky left-0 px-3 py-2 text-left font-medium"
                  scope="row"
                >
                  {person.name}
                </th>
                {dates.map((date) => (
                  <td className="px-2 py-2 text-center" key={date}>
                    {(person.days.get(date) ?? []).map((entry) => (
                      <RosterCell
                        entry={entry}
                        key={`${entry.shift_code}-${entry.starts_at_local ?? "all-day"}-${entry.availability}`}
                      />
                    ))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <Legend entries={entries} />
    </div>
  );
}

function RosterCell({ entry }: { entry: RosterCalendarEntry }) {
  const availability = AVAILABILITY_WORDS[entry.availability ?? "SCHEDULED"];
  return (
    <span className="block">
      <span className="font-medium">{entry.shift_code}</span>
      {availability ? (
        <span className="text-muted-foreground block text-xs">
          {availability}
        </span>
      ) : null}
      {entry.is_draft ? (
        <span className="text-muted-foreground block text-xs">Draft</span>
      ) : null}
    </span>
  );
}

function Legend({ entries }: { entries: RosterCalendarEntry[] }) {
  const codes = new Map<string, RosterCalendarEntry>();
  for (const entry of entries) {
    if (!codes.has(entry.shift_code)) {
      codes.set(entry.shift_code, entry);
    }
  }
  return (
    <ul
      aria-label="Shift codes"
      className="text-muted-foreground grid gap-1 text-sm sm:grid-cols-2"
    >
      {[...codes.values()].map((entry) => (
        <li
          key={`${entry.shift_code}-${entry.starts_at_local ?? "all-day"}-${entry.availability}`}
        >
          <span className="text-foreground font-medium">
            {entry.shift_code}
          </span>{" "}
          {entry.label}
          {entry.category === "WORK" ? `, ${shiftTimes(entry)}` : null}
        </li>
      ))}
    </ul>
  );
}
