import type {
  TrainingMatrixCell,
  TrainingMatrixPerson,
  TrainingMatrixPublic,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { ScrollArea, ScrollBar } from "@barrelsgd/ui/components/ui/scroll-area";
import { statusDate, TRAINING_STATUS } from "@/lib/training-status";

function Status({ cell }: { cell: TrainingMatrixCell }) {
  const status = TRAINING_STATUS[cell.status];
  const date = statusDate(cell);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant={status.variant}>{status.label}</Badge>
      {date ? (
        <span className="text-muted-foreground text-xs whitespace-nowrap tabular-nums">
          {date}
        </span>
      ) : null}
    </span>
  );
}

function role(person: TrainingMatrixPerson): string {
  return [person.position, person.department_name].filter(Boolean).join(", ");
}

/**
 * The needed courses of one person. A course that is not needed is left out:
 * on a phone it would only be noise.
 */
export function PersonTraining({
  cells,
  courses,
}: {
  cells: TrainingMatrixCell[];
  courses: TrainingMatrixPublic["courses"];
}) {
  const names = new Map(courses.map((course) => [course.key, course.name]));
  const needed = cells.filter((cell) => cell.status !== "not_needed");
  if (needed.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">No training is required.</p>
    );
  }
  return (
    <ul className="space-y-2">
      {needed.map((cell) => (
        <li
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm"
          key={cell.course_key}
        >
          <span className="min-w-0 break-words">
            {names.get(cell.course_key) ?? cell.course_key}
          </span>
          <Status cell={cell} />
        </li>
      ))}
    </ul>
  );
}

/** People against training: a table on a desk, a list per person on a phone. */
export function TrainingMatrix({ matrix }: { matrix: TrainingMatrixPublic }) {
  return (
    <>
      <ul
        aria-label="Training of each person"
        className="divide-border divide-y rounded-lg border md:hidden"
      >
        {matrix.data.map((person) => (
          <li className="space-y-3 px-4 py-4" key={person.user_id}>
            <div>
              <h2 className="font-medium break-words">{person.name}</h2>
              <p className="text-muted-foreground text-sm">{role(person)}</p>
            </div>
            <PersonTraining cells={person.cells} courses={matrix.courses} />
          </li>
        ))}
      </ul>
      {/* The scroll area takes keyboard focus when the table is wider than it. */}
      <section
        aria-label="Training matrix"
        className="hidden rounded-lg border md:block"
      >
        <ScrollArea className="rounded-[inherit]">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted">
              <tr>
                <th
                  className="bg-muted sticky left-0 min-w-56 px-4 py-3 align-bottom font-medium"
                  scope="col"
                >
                  Employee
                </th>
                {matrix.courses.map((course) => (
                  <th
                    className="min-w-36 px-4 py-3 align-bottom font-medium"
                    key={course.key}
                    scope="col"
                  >
                    {course.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {matrix.data.map((person) => (
                <tr key={person.user_id}>
                  <th
                    className="bg-background sticky left-0 max-w-64 px-4 py-3 font-medium"
                    scope="row"
                  >
                    <span className="block break-words">{person.name}</span>
                    <span className="text-muted-foreground block text-xs font-normal">
                      {role(person)}
                    </span>
                  </th>
                  {person.cells.map((cell) => (
                    <td className="px-4 py-3" key={cell.course_key}>
                      {cell.status === "not_needed" ? (
                        <span className="text-muted-foreground text-xs">
                          Not needed
                        </span>
                      ) : (
                        <Status cell={cell} />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <ScrollBar orientation="horizontal" />
        </ScrollArea>
      </section>
    </>
  );
}
