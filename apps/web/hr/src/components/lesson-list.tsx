import type {
  TrainingLessonPublic,
  TrainingProgressCell,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { LESSON_LEVEL, lessonTitle } from "@/lib/lesson-level";
import { shortDate } from "@/lib/training-status";

function detail(
  lesson: TrainingLessonPublic,
  cell: TrainingProgressCell
): string {
  const taught =
    cell.taught_on &&
    `${shortDate(cell.taught_on)}${cell.trained_by_name ? `, taught by ${cell.trained_by_name}` : ""}`;
  return [taught, lesson.minutes ? `${lesson.minutes} minutes` : null]
    .filter(Boolean)
    .join(" · ");
}

/** One person's lessons in the order of their path, with how far they came. */
export function LessonList({
  cells,
  lessons,
}: {
  cells: TrainingProgressCell[];
  lessons: TrainingLessonPublic[];
}) {
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  return (
    <ul className="divide-border divide-y">
      {cells.map((cell) => {
        const lesson = byId.get(cell.lesson_id);
        if (!lesson) {
          return null;
        }
        const level = cell.level ? LESSON_LEVEL[cell.level] : null;
        const more = detail(lesson, cell);
        return (
          <li
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm"
            key={cell.lesson_id}
          >
            <div className="min-w-0">
              {lesson.link_url ? (
                <a
                  className="inline-flex min-h-11 items-center break-words underline underline-offset-4"
                  href={lesson.link_url}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {lessonTitle(lesson)}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <p className="break-words">{lessonTitle(lesson)}</p>
              )}
              {more ? (
                <p className="text-muted-foreground text-xs">{more}</p>
              ) : null}
            </div>
            <Badge variant={level?.variant ?? "solid-light"}>
              {level?.label ?? "Not started"}
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}
