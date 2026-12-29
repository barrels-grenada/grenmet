import { describe, expect, it } from "vitest";
import {
  examCourses,
  findLesson,
  mathLab,
  nextLesson,
} from "@/content/courses";

describe.each(examCourses.map((course) => [course.name, course] as const))(
  "%s content",
  (_name, course) => {
    it("numbers its lessons in order, each with its own address", () => {
      expect(course.lessons.map((lesson) => lesson.number)).toEqual(
        course.lessons.map((_, index) => index + 1)
      );
      expect(new Set(course.lessons.map((lesson) => lesson.slug)).size).toBe(
        course.lessons.length
      );
    });

    it("gives every question one right answer among different options", () => {
      const ids = new Set<string>();
      for (const lesson of course.lessons) {
        expect(lesson.questions.length).toBeGreaterThan(0);
        for (const question of lesson.questions) {
          expect(ids.has(question.id), question.id).toBe(false);
          ids.add(question.id);
          const options = question.options.map((option) => option.id);
          const labels = question.options.map((option) => option.label);
          expect(new Set(options).size, question.id).toBe(options.length);
          expect(new Set(labels).size, question.id).toBe(labels.length);
          expect(options, question.id).toContain(question.correctOptionId);
        }
      }
    });
  }
);

describe("lesson order", () => {
  it("finds a lesson and the one after it", () => {
    expect(findLesson(mathLab, "sets")?.number).toBe(3);
    expect(nextLesson(mathLab, "sets")?.slug).toBe("measurement");
  });

  it("has nothing after the last lesson or for an unknown one", () => {
    expect(nextLesson(mathLab, "vectors-and-matrices")).toBeUndefined();
    expect(nextLesson(mathLab, "nope")).toBeUndefined();
  });
});
