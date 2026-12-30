"use client";

import type { CourseFileReport } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId, useState } from "react";
import { loadCourseFileAction } from "@/app/[orgSlug]/training/lessons/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import type { CourseFileState } from "@/lib/lesson-check-state";
import {
  COURSE_FILE_IDLE,
  COURSE_FILE_LIMIT_BYTES,
  COURSE_FILE_TOO_LARGE,
} from "@/lib/lesson-check-state";
import { useKeptForm } from "@/lib/use-kept-form";

/** Load lessons and questions from a file: look first, then load the same file. */
export function CourseFileForm({
  departmentId,
  orgSlug,
}: {
  departmentId: string;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    loadCourseFileAction,
    COURSE_FILE_IDLE
  );
  const [changedSince, setChangedSince] = useState<CourseFileState>();
  const [tooLarge, setTooLarge] = useState(false);
  const checked = state.report?.saved ? null : state.report?.checked;
  const changed = Boolean(checked) && changedSince === state;
  const feedback: CourseFileState = changed
    ? { message: "Check the file again before loading it.", status: "idle" }
    : state;
  return (
    <details open={state.message ? true : undefined}>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        Load lessons and questions from a file
      </summary>
      <AccountForm
        {...form}
        aria-label="Load a course file"
        className="grid max-w-md gap-4 pt-3 text-sm"
        onChange={() => {
          setChangedSince(state);
          setTooLarge(false);
        }}
        onSubmit={(event) => {
          const input = event.currentTarget.elements.namedItem("file");
          const file = input instanceof HTMLInputElement && input.files?.[0];
          if (file && file.size > COURSE_FILE_LIMIT_BYTES) {
            event.preventDefault();
            setTooLarge(true);
          } else {
            form.onSubmit(event);
          }
        }}
        state={state}
      >
        <HiddenFields
          values={{
            checked: changed ? "" : (checked ?? ""),
            department_id: departmentId,
            org_slug: orgSlug,
          }}
        />
        <fieldset className="min-w-0" disabled={pending}>
          <label className="space-y-1" htmlFor={`${id}-file`}>
            <span>Course file (JSON)</span>
            <Input
              accept=".json,application/json"
              className="min-h-11"
              id={`${id}-file`}
              name="file"
              required
              type="file"
            />
            <span className="text-muted-foreground block">
              Lessons are matched by their number, which never changes. What the
              file leaves out stays as it is.
            </span>
          </label>
          <CheckboxField
            defaultChecked={state.newTitles}
            id={`${id}-titles`}
            name="new_titles"
          >
            The file may give a lesson a new title. It is still the same lesson.
          </CheckboxField>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11 aria-disabled:opacity-50"
            disabled={pending}
            focusableWhenDisabled
            name="intent"
            type="submit"
            value="check"
            variant="outline"
          >
            Check the file
          </Button>
          {checked && !changed ? (
            <Button
              className="min-h-11 aria-disabled:opacity-50"
              disabled={pending}
              focusableWhenDisabled
              name="intent"
              type="submit"
              value="save"
            >
              Load it
            </Button>
          ) : null}
        </div>
        <SetupMessage
          state={
            tooLarge
              ? { message: COURSE_FILE_TOO_LARGE, status: "error" }
              : feedback
          }
        />
        {checked && !changed ? (
          <p className="text-muted-foreground">
            If the file box is empty, choose the same file again. If you change
            the file or the title box, check the file again.
          </p>
        ) : null}
        {state.report ? <Report report={state.report} /> : null}
      </AccountForm>
    </details>
  );
}

function Names({ label, names }: { label: string; names: string[] }) {
  return names.length > 0 ? (
    <div>
      <p className="font-medium">{label}</p>
      <ul className="list-disc pl-5">
        {names.map((name) => (
          <li className="break-words" key={name}>
            {name}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
}

function Report({ report }: { report: CourseFileReport }) {
  return (
    <div className="space-y-3">
      <Names label="To repair in the file" names={report.problems} />
      <Names label="New" names={report.added} />
      <Names label="Changed" names={report.changed} />
      <Names label="Left out, still a draft" names={report.drafts} />
      <p className="text-muted-foreground">
        {report.unchanged} unchanged, {report.questions} questions.
      </p>
    </div>
  );
}
