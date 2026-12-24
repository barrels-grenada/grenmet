import type { TrainingProgressPerson } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LessonCheck } from "@/components/lesson-check";
import { PersonRow } from "@/components/lesson-level-forms";
import { useKeptForm } from "@/lib/use-kept-form";

// With scripts off the server draws the page again with the answer already in it.
vi.mock("@/lib/use-kept-form", () => ({ useKeptForm: vi.fn() }));
vi.mock("@/app/[orgSlug]/training/lessons/actions", () => ({
  answerLessonAction: vi.fn(),
  recordLevelAction: vi.fn(),
  withdrawLevelAction: vi.fn(),
}));

function answered(state: object) {
  vi.mocked(useKeptForm).mockReturnValue({
    form: {},
    pending: false,
    state,
  } as never);
}

const LESSON = {
  has_text: false,
  id: "one",
  number: 1,
  question_count: 0,
  title: "Made-up",
};
const PERSON: TrainingProgressPerson = {
  can_open_record: false,
  cells: [{ lesson_id: "one", level: null, may_give: ["seen"] }],
  left: 1,
  name: "Ada Lovelace",
  paths: [],
  user_id: "ada",
};

it.each([
  ["idle", false],
  ["done", true],
  ["error", true],
])("a row with the state %s is open: %s", (status, open) => {
  answered({ message: "Recorded: seen.", status });
  render(
    <PersonRow
      entries={[]}
      lessons={[LESSON]}
      orgSlug="gaa"
      person={PERSON}
      summary="Ada"
      today="2027-01-05"
      trainers={[]}
    >
      {null}
    </PersonRow>
  );
  expect(screen.getByRole("group").hasAttribute("open")).toBe(open);
});

it("marks what was chosen", () => {
  answered({ chosen: { Q1: 1 }, message: "0 of 1 right.", status: "done" });
  render(
    <LessonCheck
      lesson={{
        can_answer: true,
        id: "one",
        questions: [{ id: "Q1", options: ["No", "Yes"], question: "Made-up?" }],
        questions_version: "v1",
      }}
      orgSlug="gaa"
    />
  );
  expect(screen.getByLabelText("Yes")).toBeChecked();
  expect(screen.getByLabelText("No")).not.toBeChecked();
});
