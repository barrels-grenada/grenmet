"use client";

import type { CourseFileReport } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId } from "react";
import { loadCourseFileAction } from "@/app/[orgSlug]/training/lessons/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import { COURSE_FILE_IDLE } from "@/lib/lesson-check-state";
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
  return (
    <AccountForm
      {...form}
      aria-label="Load a course file"
      className="grid max-w-md gap-4 pt-3 text-sm"
      state={state}
    >
      <HiddenFields
        values={{ department_id: departmentId, org_slug: orgSlug }}
      />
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
      <CheckboxField id={`${id}-titles`} name="new_titles">
        The file may give a lesson a new title. It is still the same lesson.
      </CheckboxField>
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
      </div>
      <SetupMessage state={state} />
      {state.report ? <Report report={state.report} /> : null}
    </AccountForm>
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
