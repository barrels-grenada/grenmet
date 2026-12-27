import type { Route } from "next";
import { civicQuestLessons } from "@/content/civic-quest-lessons";
import { itLabLessons } from "@/content/it-lab-lessons";
import { mathLabLessons } from "@/content/math-lab-lessons";
import type { Course, Lesson } from "@/content/types";

export const mathLab: Course = {
  id: "math-lab",
  name: "Math Lab",
  subject: "CSEC Mathematics",
  summary:
    "Nine short lessons, from number sense to vectors, for students getting ready for CSEC Mathematics.",
  lead: "Learn one idea, watch it work, then solve the next one yourself.",
  words: {
    unit: "Section",
    example: "Worked example",
    openExample: "See it worked",
    answer: "Answer",
    practice: "Try the questions",
  },
  lessons: mathLabLessons,
};

export const civicQuest: Course = {
  id: "civic-quest",
  name: "Caribbean Civic Quest",
  subject: "CSEC Social Studies",
  summary:
    "Nine missions on family, government, resources and the region, for students getting ready for CSEC Social Studies.",
  lead: "Learn the idea, open a Caribbean case file, then make the call.",
  words: {
    unit: "Mission",
    example: "Case file",
    openExample: "Open the case file",
    answer: "What the evidence says",
    practice: "Make the call",
  },
  lessons: civicQuestLessons,
};

export const itLab: Course = {
  id: "it-lab",
  name: "IT Lab",
  subject: "CSEC Information Technology",
  summary:
    "Nine short lessons, from choosing a computer to writing Python, for students getting ready for CSEC Information Technology.",
  lead: "Learn the idea, watch it solve a real problem, then try it yourself.",
  notice:
    "This is a first version. A teacher has not checked these lessons yet.",
  words: {
    unit: "Lesson",
    example: "Worked example",
    openExample: "See it worked",
    answer: "Answer",
    practice: "Try the questions",
  },
  lessons: itLabLessons,
};

export const examCourses: readonly Course[] = [mathLab, civicQuest, itLab];

export function coursePath(course: Course): Route {
  return `/${course.id}` as Route;
}

export function lessonPath(course: Course, lesson: Lesson): Route {
  return `/${course.id}/${lesson.slug}` as Route;
}

export function findLesson(course: Course, slug: string): Lesson | undefined {
  return course.lessons.find((lesson) => lesson.slug === slug);
}

export function nextLesson(course: Course, slug: string): Lesson | undefined {
  const index = course.lessons.findIndex((lesson) => lesson.slug === slug);
  return index === -1 ? undefined : course.lessons[index + 1];
}
