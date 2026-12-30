"use client";

import type {
  TrainingLessonPublic,
  TrainingProgressPerson,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { ReactNode } from "react";
import { useId } from "react";
import {
  recordLevelAction,
  withdrawLevelAction,
} from "@/app/[orgSlug]/training/lessons/actions";
import { AccountForm } from "@/components/account-form";
import {
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type { RecordLevelState } from "@/lib/lesson-check-state";
import { LESSON_LEVEL, lessonTitle } from "@/lib/lesson-level";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

export interface Colleague {
  id: string;
  name: string;
}

type Kept = ReturnType<typeof useKeptForm<SetupFormState>>;

/**
 * One person as a row that opens. With scripts off the page is drawn again after
 * saving: the row is open then, so that the answer can be seen.
 */
export function PersonRow({
  children,
  entries,
  lessons,
  orgSlug,
  person,
  summary,
  submissionId,
  today,
  trainers,
}: {
  children: ReactNode;
  entries: { id: string; label: string }[];
  lessons: TrainingLessonPublic[];
  orgSlug: string;
  person: TrainingProgressPerson;
  summary: ReactNode;
  submissionId: string;
  today: string;
  trainers: Colleague[];
}) {
  const recorded = useKeptForm<RecordLevelState>(
    recordLevelAction,
    SETUP_FORM_IDLE
  );
  const withdrawn = useKeptForm(withdrawLevelAction, SETUP_FORM_IDLE);
  const answered =
    recorded.state.status !== "idle" || withdrawn.state.status !== "idle";
  return (
    <details open={answered || undefined}>
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {summary}
      </summary>
      <div className="space-y-6 pt-2 pb-4">
        {children}
        <RecordLevel
          kept={recorded}
          lessons={lessons}
          orgSlug={orgSlug}
          person={person}
          submissionId={submissionId}
          today={today}
          trainers={trainers}
        />
        <WithdrawLevel
          entries={entries}
          kept={withdrawn}
          orgSlug={orgSlug}
          personName={person.name}
        />
      </div>
    </details>
  );
}

/** Record how far one colleague came. A plain form, so it works with scripts off. */
function RecordLevel({
  kept: { form, pending, state },
  lessons,
  orgSlug,
  person,
  submissionId,
  today,
  trainers,
}: {
  kept: ReturnType<typeof useKeptForm<RecordLevelState>>;
  lessons: TrainingLessonPublic[];
  orgSlug: string;
  person: TrainingProgressPerson;
  submissionId: string;
  today: string;
  /** Who can be named as the trainer; empty when the caller records only their own teaching. */
  trainers: Colleague[];
}) {
  const id = useId();
  const open = new Map(
    person.cells.flatMap((cell) =>
      cell.may_give.length > 0 ? [[cell.lesson_id, cell] as const] : []
    )
  );
  const levels = [...open.values()].reduce<
    TrainingProgressPerson["cells"][number]["may_give"]
  >(
    (most, cell) => (cell.may_give.length > most.length ? cell.may_give : most),
    []
  );
  if (levels.length === 0) {
    return (
      <div className="text-sm">
        <SetupMessage state={state} />
      </div>
    );
  }
  return (
    <AccountForm
      {...form}
      aria-label={`Record a lesson for ${person.name}`}
      className="grid gap-4 text-sm sm:grid-cols-2"
      state={state}
    >
      <HiddenFields
        values={{
          org_slug: orgSlug,
          submission_id: state.submissionId ?? submissionId,
          user_id: person.user_id,
        }}
      />
      <label className="min-w-0 space-y-1" htmlFor={`${id}-lesson`}>
        <span>Lesson</span>
        <select
          className={`${SELECT_CLASS} min-w-0`}
          defaultValue=""
          id={`${id}-lesson`}
          name="lesson_id"
          required
        >
          <option disabled value="">
            Choose a lesson
          </option>
          {person.cells.flatMap((cell) => {
            const lesson = lessons.find((item) => item.id === cell.lesson_id);
            return lesson && open.has(cell.lesson_id)
              ? [
                  <option key={lesson.id} value={lesson.id}>
                    {lessonTitle(lesson)}
                  </option>,
                ]
              : [];
          })}
        </select>
      </label>
      <label className="min-w-0 space-y-1" htmlFor={`${id}-level`}>
        <span>How far they came</span>
        <select
          className={`${SELECT_CLASS} min-w-0`}
          defaultValue=""
          id={`${id}-level`}
          name="level"
          required
        >
          <option disabled value="">
            Choose a level
          </option>
          {levels.map((level) => (
            <option key={level} value={level}>
              {LESSON_LEVEL[level].label}
            </option>
          ))}
        </select>
      </label>
      <label className="min-w-0 space-y-1" htmlFor={`${id}-day`}>
        <span>Day</span>
        <Input
          className="min-h-11"
          defaultValue={today}
          id={`${id}-day`}
          max={today}
          name="taught_on"
          required
          type="date"
        />
      </label>
      {trainers.length > 0 ? (
        <label className="min-w-0 space-y-1" htmlFor={`${id}-trainer`}>
          <span>Taught by</span>
          <select
            className={`${SELECT_CLASS} min-w-0`}
            defaultValue=""
            id={`${id}-trainer`}
            name="trained_by"
          >
            <option value="">Me</option>
            {trainers
              .filter((trainer) => trainer.id !== person.user_id)
              .map((trainer) => (
                <option key={trainer.id} value={trainer.id}>
                  {trainer.name}
                </option>
              ))}
          </select>
        </label>
      ) : null}
      <div className="sm:col-span-2">
        <Button
          className="min-h-11 aria-disabled:opacity-50"
          disabled={pending}
          focusableWhenDisabled
          type="submit"
        >
          {pending ? "Saving…" : "Record"}
        </Button>
        <SetupMessage state={state} />
      </div>
    </AccountForm>
  );
}

/** Take back a level that was recorded by mistake. */
function WithdrawLevel({
  entries,
  kept: { form, pending, state },
  orgSlug,
  personName,
}: {
  entries: { id: string; label: string }[];
  kept: Kept;
  orgSlug: string;
  personName: string;
}) {
  const id = useId();
  // The answer stays on the page when it was the last one.
  if (entries.length === 0) {
    return (
      <div className="text-sm">
        <SetupMessage state={state} />
      </div>
    );
  }
  return (
    <details open={state.status !== "idle" || undefined}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        Withdraw a level
      </summary>
      <AccountForm
        {...form}
        aria-label={`Withdraw a level of ${personName}`}
        className="grid gap-4 text-sm sm:grid-cols-2"
        state={state}
      >
        <HiddenFields values={{ org_slug: orgSlug }} />
        <label className="min-w-0 space-y-1" htmlFor={`${id}-entry`}>
          <span>Recorded by mistake</span>
          <select
            className={`${SELECT_CLASS} min-w-0`}
            defaultValue=""
            id={`${id}-entry`}
            name="entry_id"
            required
          >
            <option disabled value="">
              Choose a lesson
            </option>
            {entries.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1" htmlFor={`${id}-reason`}>
          <span>Reason</span>
          <Input
            className="min-h-11"
            id={`${id}-reason`}
            maxLength={500}
            minLength={5}
            name="reason"
            required
          />
        </label>
        <div className="sm:col-span-2">
          <Button
            className="min-h-11 aria-disabled:opacity-50"
            disabled={pending}
            focusableWhenDisabled
            type="submit"
            variant="outline"
          >
            {pending ? "Saving…" : "Withdraw"}
          </Button>
          <SetupMessage state={state} />
        </div>
      </AccountForm>
    </details>
  );
}
