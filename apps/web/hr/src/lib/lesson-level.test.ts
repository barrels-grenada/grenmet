import { describe, expect, it } from "vitest";
import { leftWords, lessonsByNumber } from "@/lib/lesson-level";

const lesson = (number: number) => ({
  id: `id-${number}`,
  has_text: false,
  recording_url: null,
  link_url: null,
  minutes: null,
  number,
  title: `Lesson ${number}`,
});
const LESSONS = [3, 4, 5, 20].map(lesson);

describe("lessonsByNumber", () => {
  it("keeps the order in which the numbers are written", () => {
    expect(lessonsByNumber("20, 3 4;5", LESSONS)).toEqual({
      ids: ["id-20", "id-3", "id-4", "id-5"],
      wrong: [],
    });
  });

  it("names a number that is unknown or written twice", () => {
    expect(lessonsByNumber("3, 7, 3, four", LESSONS)).toEqual({
      ids: ["id-3"],
      wrong: ["7", "3", "four"],
    });
  });
});

it("says how many lessons are left", () => {
  expect([leftWords(0, 0), leftWords(0, 4), leftWords(2, 4)]).toEqual([
    "No lessons",
    "All done",
    "2 of 4 left",
  ]);
});
