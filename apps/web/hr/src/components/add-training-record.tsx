"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import { addTrainingRecordAction } from "@/app/[orgSlug]/training/actions";
import { AccountForm } from "@/components/account-form";
import type { AddTrainingState } from "@/lib/add-training-state";
import { ADD_TRAINING_IDLE } from "@/lib/add-training-state";

/**
 * Add a training record for one person. A plain form with a server action, so
 * it submits with scripts off.
 */
export function AddTrainingRecord({
  courses = [],
  orgSlug,
  userId,
}: {
  /** Names of required courses: the matrix matches a record by its name. */
  courses?: string[];
  orgSlug: string;
  userId: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<AddTrainingState, FormData>(
    addTrainingRecordAction.bind(null, orgSlug, userId),
    ADD_TRAINING_IDLE
  );

  return (
    <AccountForm
      action={action}
      aria-label="Add training record"
      className="grid max-w-md gap-3"
      state={state}
    >
      <label htmlFor={`${id}-course`}>
        Course
        <Input
          id={`${id}-course`}
          list={`${id}-courses`}
          maxLength={200}
          name="course_name"
          required
        />
      </label>
      <datalist id={`${id}-courses`}>
        {courses.map((course) => (
          <option key={course} value={course} />
        ))}
      </datalist>
      <label htmlFor={`${id}-provider`}>
        Training provider
        <Input id={`${id}-provider`} maxLength={200} name="provider" required />
      </label>
      <label htmlFor={`${id}-date`}>
        Training end date
        <Input id={`${id}-date`} name="completed_on" required type="date" />
      </label>
      <label htmlFor={`${id}-result`}>
        Result
        <select
          className="border-input bg-background block w-full rounded-md border p-2 text-sm"
          defaultValue="completed"
          id={`${id}-result`}
          name="result"
        >
          <option value="completed">Completed</option>
          <option value="attended">Attended</option>
          <option value="failed">Failed</option>
        </select>
      </label>
      <label htmlFor={`${id}-expiry`}>
        Expiry date (optional, completed results only)
        <Input id={`${id}-expiry`} name="expires_on" type="date" />
      </label>
      <label htmlFor={`${id}-notes`}>
        Notes (optional)
        <Input id={`${id}-notes`} maxLength={2000} name="notes" />
      </label>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save training record"}
        </Button>
      </div>
      {state.message ? (
        <p role={state.status === "error" ? "alert" : "status"}>
          {state.message}
        </p>
      ) : null}
    </AccountForm>
  );
}
