"use client";

import type { TrainingLessonDetail } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { answerLessonAction } from "@/app/[orgSlug]/training/lessons/actions";
import { AccountForm } from "@/components/account-form";
import { HiddenFields, SetupMessage } from "@/components/setup-field";
import { ANSWER_PREFIX, CHECK_IDLE } from "@/lib/lesson-check-state";
import { useKeptForm } from "@/lib/use-kept-form";

/** The check questions of a lesson. The answers come back once all are chosen. */
export function LessonCheck({
  lesson,
  orgSlug,
}: {
  lesson: Pick<
    TrainingLessonDetail,
    "can_answer" | "id" | "questions" | "questions_version"
  >;
  orgSlug: string;
}) {
  const { form, pending, state } = useKeptForm(answerLessonAction, CHECK_IDLE, {
    keep: true,
  });
  const answers = new Map(
    state.checked?.answers.map((answer) => [answer.question_id, answer])
  );
  return (
    <AccountForm
      {...form}
      aria-labelledby="check-heading"
      className="max-w-prose"
      state={state}
    >
      <HiddenFields
        values={{
          lesson_id: lesson.id,
          org_slug: orgSlug,
          questions_version: lesson.questions_version,
        }}
      />
      <ol className="space-y-6">
        {lesson.questions.map((question, place) => {
          const answer = answers.get(question.id);
          return (
            <li key={question.id}>
              <fieldset disabled={!lesson.can_answer}>
                <legend className="font-medium">
                  {place + 1}. {question.question}
                </legend>
                {question.options.map((option, index) => (
                  <label
                    className="flex min-h-11 items-center gap-3"
                    key={option}
                  >
                    <input
                      defaultChecked={state.chosen?.[question.id] === index}
                      name={`${ANSWER_PREFIX}${question.id}`}
                      required
                      type="radio"
                      value={index}
                    />
                    {option}
                  </label>
                ))}
                {answer ? (
                  <p className="border-border border-l-2 pl-3 text-sm">
                    <strong>{answer.right ? "Right." : "Not right."}</strong>{" "}
                    {answer.right
                      ? null
                      : `The answer is: ${question.options[answer.correct_index]}. `}
                    {answer.why}
                  </p>
                ) : null}
              </fieldset>
            </li>
          );
        })}
      </ol>
      {lesson.can_answer ? (
        <div className="space-y-2 pt-4">
          <Button
            className="min-h-11 aria-disabled:opacity-50"
            disabled={pending}
            focusableWhenDisabled
            type="submit"
          >
            {pending ? "Checking…" : "Check my answers"}
          </Button>
          <SetupMessage state={state} />
        </div>
      ) : null}
    </AccountForm>
  );
}
