"use client";

import type {
  TrainingLessonPublic,
  TrainingProgressPerson,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId } from "react";
import {
  recordLevelAction,
  withdrawLevelAction,
} from "@/app/[orgSlug]/training/lessons/actions";
import {
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import { LESSON_LEVEL, lessonTitle } from "@/lib/lesson-level";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

export interface Colleague {
  id: string;
  name: string;
}

/** Record how far one colleague came. A plain form, so it works with scripts off. */
export function RecordLevel({
  lessons,
  orgSlug,
  person,
  today,
  trainers,
}: {
  lessons: TrainingLessonPublic[];
  orgSlug: string;
  person: TrainingProgressPerson;
  today: string;
  /** Who can be named as the trainer; empty when the caller records only their own teaching. */
  trainers: Colleague[];
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    recordLevelAction,
    SETUP_FORM_IDLE
  );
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
    return null;
  }
  return (
    <form
      {...form}
      aria-label={`Record a lesson for ${person.name}`}
      className="grid gap-4 text-sm sm:grid-cols-2"
    >
      <HiddenFields values={{ org_slug: orgSlug, user_id: person.user_id }} />
      <label className="space-y-1" htmlFor={`${id}-lesson`}>
        <span>Lesson</span>
        <select
          className={SELECT_CLASS}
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
      <label className="space-y-1" htmlFor={`${id}-level`}>
        <span>How far they came</span>
        <select
          className={SELECT_CLASS}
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
      <label className="space-y-1" htmlFor={`${id}-day`}>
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
        <label className="space-y-1" htmlFor={`${id}-trainer`}>
          <span>Taught by</span>
          <select
            className={SELECT_CLASS}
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
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Saving…" : "Record"}
        </Button>
        <SetupMessage state={state} />
      </div>
    </form>
  );
}

/** Take back a level that was recorded by mistake. */
export function WithdrawLevel({
  entries,
  orgSlug,
  personName,
}: {
  entries: { id: string; label: string }[];
  orgSlug: string;
  personName: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    withdrawLevelAction,
    SETUP_FORM_IDLE
  );
  // The answer stays on the page when it was the last one.
  if (entries.length === 0) {
    return (
      <div className="text-sm">
        <SetupMessage state={state} />
      </div>
    );
  }
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        Withdraw a level
      </summary>
      <form
        {...form}
        aria-label={`Withdraw a level of ${personName}`}
        className="grid gap-4 text-sm sm:grid-cols-2"
      >
        <HiddenFields values={{ org_slug: orgSlug }} />
        <label className="space-y-1" htmlFor={`${id}-entry`}>
          <span>Recorded by mistake</span>
          <select
            className={SELECT_CLASS}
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
        <label className="space-y-1" htmlFor={`${id}-reason`}>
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
            className="min-h-11"
            disabled={pending}
            type="submit"
            variant="outline"
          >
            {pending ? "Saving…" : "Withdraw"}
          </Button>
          <SetupMessage state={state} />
        </div>
      </form>
    </details>
  );
}
