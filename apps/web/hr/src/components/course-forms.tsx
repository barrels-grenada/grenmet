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
import type { FormEvent, ReactNode } from "react";
import { useId, useState } from "react";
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
import type { CourseEditState } from "@/lib/lesson-check-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

interface Place {
  account: string;
  departmentId: string;
  orgSlug: string;
}

const placeFields = ({ departmentId, orgSlug }: Place) => ({
  department_id: departmentId,
  org_slug: orgSlug,
});

function useCourseEditor<Fields>(
  save: typeof saveLessonAction,
  current: Fields,
  account: string
) {
  const { form, pending, state } = useKeptForm<CourseEditState>(
    save,
    SETUP_FORM_IDLE
  );
  const [draft, setDraft] = useState<Fields>();
  const kept = state.attempt?.account === account ? state.attempt : undefined;
  // Keep the field defaults with their version while the form has a draft.
  const hold = () => setDraft((existing) => existing ?? current);
  return {
    fields: draft ?? current,
    form: {
      ...form,
      onChange: hold,
      onReset: () => setDraft(undefined),
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        hold();
        form.onSubmit(event);
      },
    },
    kept,
    pending,
    state,
  };
}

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

function EditSection({
  children,
  label,
  open,
}: {
  children: ReactNode;
  label: string;
  open: boolean;
}) {
  return (
    <details className="min-w-0" open={open || undefined}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        {label}
      </summary>
      {children}
    </details>
  );
}

/** Add a lesson, or change `lesson`. */
export function LessonForm({
  lesson: currentLesson,
  nextNumber: currentNextNumber,
  place,
}: {
  lesson?: TrainingLessonPublic;
  nextNumber?: number | null;
  place: Place;
}) {
  const id = useId();
  const {
    fields,
    form,
    kept: attempt,
    pending,
    state,
  } = useCourseEditor(
    saveLessonAction,
    { lesson: currentLesson, nextNumber: currentNextNumber },
    place.account
  );
  const { lesson, nextNumber } = fields;
  const kept = attempt?.fields;
  const updatedAt = kept?.updated_at ?? lesson?.updated_at ?? "";
  const editor = (
    <AccountForm
      {...form}
      aria-label={lesson ? `Change ${lesson.title}` : "Add a lesson"}
      className="grid max-w-md min-w-0 gap-4 pt-3 text-sm [overflow-wrap:anywhere]"
      state={state}
    >
      <HiddenFields
        values={{
          ...placeFields(place),
          lesson_id: lesson?.id ?? "",
          updated_at: updatedAt,
        }}
      />
      {lesson ? null : (
        <Field
          hint="It stays with this lesson for good, also after the lesson ends."
          id={`${id}-number`}
          label="Number"
        >
          <Input
            className="min-h-11"
            defaultValue={kept?.number ?? nextNumber ?? undefined}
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
          defaultValue={kept?.title ?? lesson?.title}
          id={`${id}-title`}
          maxLength={200}
          name="title"
          required
        />
      </Field>
      <Field id={`${id}-minutes`} label="Minutes (optional)">
        <Input
          className="min-h-11"
          defaultValue={kept?.minutes ?? lesson?.minutes ?? undefined}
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
          defaultValue={kept?.link_url ?? lesson?.link_url ?? undefined}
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
          defaultValue={
            kept?.recording_url ?? lesson?.recording_url ?? undefined
          }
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
  return (
    <EditSection
      label={lesson ? "Change" : "Add a lesson"}
      open={state.status !== "idle"}
    >
      {editor}
    </EditSection>
  );
}

/** Write the text of a lesson. What was typed stays when saving fails. */
export function LessonTextForm({
  account,
  lesson: currentLesson,
  orgSlug,
}: {
  account: string;
  lesson: Pick<
    TrainingLessonDetail,
    "body" | "department" | "id" | "title" | "updated_at"
  >;
  orgSlug: string;
}) {
  const id = useId();
  const {
    fields: lesson,
    form,
    kept: attempt,
    pending,
    state,
  } = useCourseEditor(writeLessonTextAction, currentLesson, account);
  const kept = attempt?.fields;
  const updatedAt = kept?.updated_at ?? lesson.updated_at;
  return (
    <EditSection
      label={lesson.body ? "Change the text" : "Write the text"}
      open={state.status !== "idle"}
    >
      <AccountForm
        {...form}
        aria-label={`Text of ${lesson.title}`}
        // One column that may be narrower than a long web address in the text.
        className="grid max-w-2xl grid-cols-1 gap-4 pt-3 text-sm"
        state={state}
      >
        <HiddenFields
          values={{
            ...placeFields({
              account,
              departmentId: lesson.department.id,
              orgSlug,
            }),
            lesson_id: lesson.id,
            updated_at: updatedAt,
          }}
        />
        <Field
          hint="Start a heading with ##, a step with 1. and a point with -. Put ** around bold words and * around italic ones. Name no colleagues or passwords."
          id={`${id}-body`}
          label="Text"
        >
          <Textarea
            defaultValue={kept?.body ?? lesson.body ?? ""}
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
    </EditSection>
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
  course: currentCourse,
  path: currentPath,
  place,
}: {
  course: Pick<TrainingCoursePublic, "lessons" | "people">;
  path?: TrainingPathPublic;
  place: Place;
}) {
  const id = useId();
  const { fields, form, kept, pending, state } = useCourseEditor(
    savePathAction,
    { course: currentCourse, path: currentPath },
    place.account
  );
  const { course, path } = fields;
  const updatedAt = kept?.fields.updated_at ?? path?.updated_at ?? "";
  const everyone = kept
    ? kept.fields.for === "everyone"
    : (path?.everyone ?? false);
  const editor = (
    <AccountForm
      {...form}
      aria-label={path ? `Change ${path.name}` : "Add a path"}
      className="grid max-w-md min-w-0 gap-4 pt-3 text-sm [overflow-wrap:anywhere]"
      state={state}
    >
      <HiddenFields
        values={{
          ...placeFields(place),
          path_id: path?.id ?? "",
          updated_at: updatedAt,
        }}
      />
      <Field id={`${id}-name`} label="Name">
        <Input
          className="min-h-11"
          defaultValue={kept?.fields.name ?? path?.name}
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
          defaultValue={kept?.fields.lessons ?? numbersOf(path, course.lessons)}
          id={`${id}-lessons`}
          name="lessons"
        />
      </Field>
      <fieldset>
        <legend>Who it is for</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input
            defaultChecked={everyone}
            name="for"
            type="radio"
            value="everyone"
          />
          Everybody in the department
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input
            defaultChecked={!everyone}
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
                defaultChecked={(kept?.members ?? path?.member_ids)?.includes(
                  person.user_id
                )}
                name="member_ids"
                type="checkbox"
                value={person.user_id}
              />
              <span className="min-w-0">{person.name}</span>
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
  return (
    <EditSection
      label={path ? "Change" : "Add a path"}
      open={state.status !== "idle"}
    >
      {editor}
    </EditSection>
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
