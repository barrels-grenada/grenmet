import { describe, expect, it } from "vitest";
import { mathLab } from "@/content/courses";
import type { LessonAction } from "@/lib/lesson-run";
import { FIRST_STEP, lessonRun } from "@/lib/lesson-run";

const questions = mathLab.lessons[0]?.questions ?? [];
const reduce = lessonRun(questions);
const play = (...actions: LessonAction[]) => actions.reduce(reduce, FIRST_STEP);
const answer = (index: number, right: boolean): LessonAction[] => {
  const question = questions[index];
  const optionId = right
    ? question?.correctOptionId
    : question?.options.find((o) => o.id !== question.correctOptionId)?.id;
  return [
    { type: "select", optionId: optionId ?? "" },
    { type: "check" },
    { type: "next" },
  ];
};

describe("a run through a lesson", () => {
  it("counts only right answers and ends at the result", () => {
    const end = play(
      { type: "practise" },
      ...answer(0, true),
      ...answer(1, false),
      ...answer(2, true)
    );
    expect(end).toMatchObject({ step: "result", correct: 2 });
  });

  it("does not check without a choice or move on without a check", () => {
    const start = play({ type: "practise" });
    expect(reduce(start, { type: "check" })).toBe(start);
    expect(reduce(start, { type: "next" })).toBe(start);
  });

  it("counts an answer once and locks it after the check", () => {
    const [select, check] = answer(0, true) as [LessonAction, LessonAction];
    const checked = play({ type: "practise" }, select, check);
    expect(reduce(checked, check)).toBe(checked);
    expect(reduce(checked, { type: "select", optionId: "a" })).toBe(checked);
  });

  it("starts the count again on a new run", () => {
    const again = play(
      { type: "practise" },
      ...answer(0, true),
      { type: "show", step: "learn" },
      { type: "practise" }
    );
    expect(again).toMatchObject({ correct: 0, questionIndex: 0 });
  });
});
