import type {
  TrainingLessonPublic,
  TrainingProgressCell,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Route } from "next";
import Link from "next/link";
import { checkWords, LESSON_LEVEL, lessonTitle } from "@/lib/lesson-level";
import { shortDate } from "@/lib/training-status";

function detail(
  lesson: TrainingLessonPublic,
  cell: TrainingProgressCell
): string {
  const taught =
    cell.taught_on &&
    `${shortDate(cell.taught_on)}${cell.trained_by_name ? `, taught by ${cell.trained_by_name}` : ""}`;
  const check = cell.check ? `check: ${checkWords(cell.check)}` : null;
  return [taught, check, lesson.minutes ? `${lesson.minutes} minutes` : null]
    .filter(Boolean)
    .join(" · ");
}

const LINK_CLASS = "inline-block min-h-11 py-2 underline underline-offset-4";

/** Opens the lesson's page, or its address elsewhere when that is all there is. */
function LessonName({
  lesson,
  orgSlug,
}: {
  lesson: TrainingLessonPublic;
  orgSlug: string;
}) {
  if (lesson.has_text || lesson.recording_url || lesson.question_count > 0) {
    return (
      <Link
        className={LINK_CLASS}
        href={`/${orgSlug}/training/lessons/${lesson.id}` as Route}
      >
        {lessonTitle(lesson)}
      </Link>
    );
  }
  if (lesson.link_url) {
    return (
      <a
        className={LINK_CLASS}
        href={lesson.link_url}
        rel="noopener noreferrer"
        target="_blank"
      >
        {lessonTitle(lesson)}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return <p className="break-words">{lessonTitle(lesson)}</p>;
}

/** One person's lessons in the order of their path, with how far they came. */
export function LessonList({
  cells,
  lessons,
  orgSlug,
}: {
  cells: TrainingProgressCell[];
  lessons: TrainingLessonPublic[];
  orgSlug: string;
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
            <div className="max-w-full min-w-0 [overflow-wrap:anywhere]">
              <LessonName lesson={lesson} orgSlug={orgSlug} />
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
