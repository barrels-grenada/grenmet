"use client";

import type {
  TrainingCoursePublic,
  TrainingLessonDetail,
  TrainingLessonPublic,
  TrainingPathPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { ReactNode } from "react";
import { useId } from "react";
import {
  endCourseItemAction,
  saveLessonAction,
  savePathAction,
  writeLessonTextAction,
} from "@/app/[orgSlug]/training/lessons/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

interface Place {
  departmentId: string;
  orgSlug: string;
}

const placeFields = ({ departmentId, orgSlug }: Place) => ({
  department_id: departmentId,
  org_slug: orgSlug,
});

function Field({
  children,
  hint,
  id,
  label,
}: {
  children: ReactNode;
  hint?: string;
  id: string;
  label: string;
}) {
  return (
    <label className="space-y-1" htmlFor={id}>
      <span>{label}</span>
      {children}
      {hint ? (
        <span className="text-muted-foreground block">{hint}</span>
      ) : null}
    </label>
  );
}

/** Add a lesson, or change `lesson`. */
export function LessonForm({
  lesson,
  nextNumber,
  place,
}: {
  lesson?: TrainingLessonPublic;
  nextNumber?: number | null;
  place: Place;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    saveLessonAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label={lesson ? `Change ${lesson.title}` : "Add a lesson"}
      className="grid max-w-md gap-4 pt-3 text-sm"
      state={state}
    >
      <HiddenFields
        values={{ ...placeFields(place), lesson_id: lesson?.id ?? "" }}
      />
      {lesson ? null : (
        <Field
          hint="It stays with this lesson for good, also after the lesson ends."
          id={`${id}-number`}
          label="Number"
        >
          <Input
            className="min-h-11"
            defaultValue={nextNumber ?? undefined}
            id={`${id}-number`}
            max={999}
            min={1}
            name="number"
            required
            type="number"
          />
        </Field>
      )}
      <Field id={`${id}-title`} label="Title">
        <Input
          className="min-h-11"
          defaultValue={lesson?.title}
          id={`${id}-title`}
          maxLength={200}
          name="title"
          required
        />
      </Field>
      <Field id={`${id}-minutes`} label="Minutes (optional)">
        <Input
          className="min-h-11"
          defaultValue={lesson?.minutes ?? undefined}
          id={`${id}-minutes`}
          max={480}
          min={1}
          name="minutes"
          type="number"
        />
      </Field>
      <Field
        hint="An address that starts with https. Check that your colleagues can open it."
        id={`${id}-link`}
        label="Where more can be read (optional)"
      >
        <Input
          className="min-h-11"
          defaultValue={lesson?.link_url ?? undefined}
          id={`${id}-link`}
          maxLength={2000}
          name="link_url"
          pattern="https://.*"
          type="url"
        />
      </Field>
      <Field
        hint="An address that starts with https, from a place that only your colleagues can open."
        id={`${id}-recording`}
        label="Recording (optional)"
      >
        <Input
          className="min-h-11"
          defaultValue={lesson?.recording_url ?? undefined}
          id={`${id}-recording`}
          maxLength={2000}
          name="recording_url"
          pattern="https://.*"
          type="url"
        />
      </Field>
      <div>
        <Button
          className="min-h-11 aria-disabled:opacity-50"
          disabled={pending}
          focusableWhenDisabled
          type="submit"
        >
          {pending ? "Saving…" : "Save lesson"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Write the text of a lesson. What was typed stays when saving fails. */
export function LessonTextForm({
  lesson,
  orgSlug,
}: {
  lesson: Pick<TrainingLessonDetail, "body" | "department" | "id" | "title">;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    writeLessonTextAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label={`Text of ${lesson.title}`}
      className="grid max-w-2xl gap-4 pt-3 text-sm"
      state={state}
    >
      <HiddenFields
        values={{
          ...placeFields({ departmentId: lesson.department.id, orgSlug }),
          lesson_id: lesson.id,
        }}
      />
      <Field
        hint="Start a heading with ##, a step with 1. and a point with -. Put ** around bold words and * around italic ones. Name no colleagues or passwords."
        id={`${id}-body`}
        label="Text"
      >
        <Textarea
          defaultValue={lesson.body ?? ""}
          id={`${id}-body`}
          maxLength={20_000}
          name="body"
          rows={20}
        />
      </Field>
      <div>
        <Button
          className="min-h-11 aria-disabled:opacity-50"
          disabled={pending}
          focusableWhenDisabled
          type="submit"
        >
          {pending ? "Saving…" : "Save text"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

function numbersOf(
  path: TrainingPathPublic | undefined,
  lessons: TrainingLessonPublic[]
): string {
  const numbers = new Map(lessons.map((item) => [item.id, item.number]));
  return (path?.lesson_ids ?? []).map((id) => numbers.get(id)).join(", ");
}

/** Add a path, or change `path`. */
export function PathForm({
  course,
  path,
  place,
}: {
  course: Pick<TrainingCoursePublic, "lessons" | "people">;
  path?: TrainingPathPublic;
  place: Place;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(savePathAction, SETUP_FORM_IDLE);
  return (
    <AccountForm
      {...form}
      aria-label={path ? `Change ${path.name}` : "Add a path"}
      className="grid max-w-md gap-4 pt-3 text-sm"
      state={state}
    >
      <HiddenFields
        values={{ ...placeFields(place), path_id: path?.id ?? "" }}
      />
      <Field id={`${id}-name`} label="Name">
        <Input
          className="min-h-11"
          defaultValue={path?.name}
          id={`${id}-name`}
          maxLength={100}
          name="name"
          required
        />
      </Field>
      <Field
        hint="The numbers in the order in which they are taught, such as 3, 4, 5, 20."
        id={`${id}-lessons`}
        label="Lessons"
      >
        <Input
          className="min-h-11"
          defaultValue={numbersOf(path, course.lessons)}
          id={`${id}-lessons`}
          name="lessons"
        />
      </Field>
      <fieldset>
        <legend>Who it is for</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input
            defaultChecked={path?.everyone ?? false}
            name="for"
            type="radio"
            value="everyone"
          />
          Everybody in the department
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input
            defaultChecked={!path?.everyone}
            name="for"
            type="radio"
            value="chosen"
          />
          Only the people ticked here
        </label>
        <div className="border-border ml-1 border-l pl-4">
          {course.people.map((person) => (
            <label
              className="flex min-h-11 items-center gap-2"
              key={person.user_id}
            >
              <input
                defaultChecked={path?.member_ids.includes(person.user_id)}
                name="member_ids"
                type="checkbox"
                value={person.user_id}
              />
              {person.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <Button
          className="min-h-11 aria-disabled:opacity-50"
          disabled={pending}
          focusableWhenDisabled
          type="submit"
        >
          {pending ? "Saving…" : "Save path"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** End a lesson or a path. What people reached is kept. */
export function EndCourseItem({
  itemId,
  name,
  place,
}: {
  itemId: string;
  name: string;
  place: Place;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    endCourseItemAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm {...form} className="pt-3 text-sm" state={state}>
      <HiddenFields values={{ ...placeFields(place), item_id: itemId }} />
      <CheckboxField id={`${id}-sure`} name="sure">
        Yes, end it. What people reached is kept.
      </CheckboxField>
      <Button
        aria-label={`End ${name}`}
        className="min-h-11 aria-disabled:opacity-50"
        disabled={pending}
        focusableWhenDisabled
        type="submit"
        variant="outline"
      >
        {pending ? "Saving…" : "End"}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
