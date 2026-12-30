import type { Question } from "@/content/types";

/** One run through a lesson: ideas, then the example, the questions, the result. */
export interface LessonRun {
  readonly checked: boolean;
  readonly correct: number;
  readonly questionIndex: number;
  readonly selected: string | null;
  readonly step: "learn" | "example" | "practice" | "result";
}

export type LessonAction =
  | { readonly type: "show"; readonly step: "learn" | "example" }
  | { readonly type: "practise" }
  | { readonly type: "select"; readonly optionId: string }
  | { readonly type: "check" }
  | { readonly type: "next" };

export const FIRST_STEP: LessonRun = {
  step: "learn",
  questionIndex: 0,
  selected: null,
  checked: false,
  correct: 0,
};

export function lessonRun(
  questions: readonly Question[]
): (run: LessonRun, action: LessonAction) => LessonRun {
  return (run, action) => {
    switch (action.type) {
      case "show":
        return { ...FIRST_STEP, step: action.step };
      case "practise":
        return { ...FIRST_STEP, step: "practice" };
      case "select":
        return run.checked ? run : { ...run, selected: action.optionId };
      case "check": {
        if (run.checked || run.selected === null) {
          return run;
        }
        const right =
          questions[run.questionIndex]?.correctOptionId === run.selected;
        return {
          ...run,
          checked: true,
          correct: run.correct + (right ? 1 : 0),
        };
      }
      case "next": {
        if (!run.checked) {
          return run;
        }
        if (run.questionIndex === questions.length - 1) {
          return { ...run, step: "result" };
        }
        return {
          ...run,
          questionIndex: run.questionIndex + 1,
          selected: null,
          checked: false,
        };
      }
      default:
        return run;
    }
  };
}
