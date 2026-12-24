"use client";

import type {
  TrainingCoursePublic,
  TrainingLessonPublic,
  TrainingPathPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { ReactNode } from "react";
import { useId } from "react";
import {
  endCourseItemAction,
  saveLessonAction,
  savePathAction,
} from "@/app/[orgSlug]/training/lessons/actions";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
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
  nextNumber?: number;
  place: Place;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(saveLessonAction);
  return (
    <form
      {...form}
      aria-label={lesson ? `Change ${lesson.title}` : "Add a lesson"}
      className="grid max-w-md gap-4 pt-3 text-sm"
    >
      <HiddenFields
        values={{ ...placeFields(place), lesson_id: lesson?.id ?? "" }}
      />
      <Field id={`${id}-number`} label="Number">
        <Input
          className="min-h-11"
          defaultValue={lesson?.number ?? nextNumber}
          id={`${id}-number`}
          max={999}
          min={1}
          name="number"
          required
          type="number"
        />
      </Field>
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
        label="Where the lesson can be read (optional)"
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
      <div>
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Saving…" : "Save lesson"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </form>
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
  const { form, pending, state } = useKeptForm(savePathAction);
  return (
    <form
      {...form}
      aria-label={path ? `Change ${path.name}` : "Add a path"}
      className="grid max-w-md gap-4 pt-3 text-sm"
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
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Saving…" : "Save path"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </form>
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
  const { form, pending, state } = useKeptForm(endCourseItemAction);
  return (
    <form {...form} className="pt-3 text-sm">
      <HiddenFields values={{ ...placeFields(place), item_id: itemId }} />
      <CheckboxField id={`${id}-sure`} name="sure">
        Yes, end it. What people reached is kept.
      </CheckboxField>
      <Button
        aria-label={`End ${name}`}
        className="min-h-11"
        disabled={pending}
        type="submit"
        variant="outline"
      >
        {pending ? "Saving…" : "End"}
      </Button>
      <SetupMessage state={state} />
    </form>
  );
}
