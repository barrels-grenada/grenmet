import { describe, expect, it } from "vitest";
import { checkWords, leftWords, lessonsByNumber } from "@/lib/lesson-level";

const lesson = (number: number) => ({
  id: `id-${number}`,
  has_text: false,
  question_count: 0,
  updated_at: "2027-01-05T12:00:00.123456Z",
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

it("gives a check its day in Grenada, not the server's", () => {
  const check = {
    correct: 2,
    taken_at: "2027-01-06T02:00:00Z",
    total: 3,
    questions_changed: false,
  };
  expect(checkWords({ ...check, tries: 1 })).toBe("2 of 3 right on 5 Jan 2027");
  expect(checkWords({ ...check, tries: 2 })).toBe(
    "2 of 3 right on 5 Jan 2027, 2 tries"
  );
  expect(checkWords({ ...check, questions_changed: true, tries: 1 })).toBe(
    "2 of 3 right on 5 Jan 2027, before the questions changed"
  );
});

it("says how many lessons are left", () => {
  expect([leftWords(0, 0), leftWords(0, 4), leftWords(2, 4)]).toEqual([
    "No lessons",
    "Lessons shown are done",
    "2 of 4 left",
  ]);
});
