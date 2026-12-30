import type {
  CheckResult,
  TrainingLessonPublic,
  TrainingLevel,
} from "@barrelsgd/api-client";
import { grenadaToday } from "@/lib/read-sign-format";
import { shortDate } from "@/lib/training-status";

/** Each level in words with its badge tone: the word carries the meaning. */
export const LESSON_LEVEL: Record<
  TrainingLevel,
  { label: string; variant: "solid-light" | "solid-success" | "solid-warning" }
> = {
  alone: { label: "Done alone", variant: "solid-success" },
  can_teach: { label: "Can teach", variant: "solid-success" },
  seen: { label: "Seen", variant: "solid-warning" },
  with_help: { label: "Done with help", variant: "solid-warning" },
};

export function isLevel(value: string): value is TrainingLevel {
  return Object.hasOwn(LESSON_LEVEL, value);
}

export function lessonTitle(
  lesson: Pick<TrainingLessonPublic, "number" | "title">
): string {
  return `${lesson.number}. ${lesson.title}`;
}

const SEPARATOR = /[\s,;]+/u;

/**
 * The lessons behind "3, 4, 5, 20", in that order. A number that is unknown or
 * written twice comes back in `wrong`, so that nothing is dropped silently.
 */
export function lessonsByNumber(
  text: string,
  lessons: readonly TrainingLessonPublic[]
): { ids: string[]; wrong: string[] } {
  const byNumber = new Map(
    lessons.map((lesson) => [String(lesson.number), lesson.id])
  );
  const ids: string[] = [];
  const wrong: string[] = [];
  for (const part of text.split(SEPARATOR).filter(Boolean)) {
    const id = byNumber.get(part);
    if (id && !ids.includes(id)) {
      ids.push(id);
    } else {
      wrong.push(part);
    }
  }
  return { ids, wrong };
}

/** "2 of 3 right on 5 Jan 2027, 2 tries, before the questions changed". */
export function checkWords(check: CheckResult): string {
  const day = grenadaToday(new Date(check.taken_at));
  const tries = check.tries > 1 ? `, ${check.tries} tries` : "";
  const old = check.questions_changed ? ", before the questions changed" : "";
  return `${check.correct} of ${check.total} right on ${shortDate(day)}${tries}${old}`;
}

/** "2 lessons left", or that everything is done. */
export function leftWords(left: number, all: number): string {
  if (all === 0) {
    return "No lessons";
  }
  if (left === 0) {
    return "Lessons shown are done";
  }
  return `${left} of ${all} left`;
}
