"use client";

import type { GradeSetup } from "@barrelsgd/api-client";
import { Button, buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { cn } from "@barrelsgd/ui/lib/utils";
import { UserPlus } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useActionState, useId } from "react";
import { addStaffAction } from "@/app/[orgSlug]/staff/actions";
import { AccountForm } from "@/components/account-form";
import type { AddStaffState } from "@/lib/add-staff-state";
import { ADD_STAFF_IDLE } from "@/lib/add-staff-state";

const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

/**
 * Add staff in one step (#3237). A plain form with a server action, inside a
 * `details` element, so it opens and submits with scripts off. The department
 * comes from the chosen grade.
 */
export function AddStaff({
  grades,
  jobRoles = false,
  orgSlug,
}: {
  grades: GradeSetup[];
  /** Offer the roles of the job as the next step (`jobRolesOffered`). */
  jobRoles?: boolean;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<AddStaffState, FormData>(
    addStaffAction.bind(null, orgSlug),
    ADD_STAFF_IDLE
  );
  const active = grades.filter((grade) => grade.is_active);

  return (
    <details
      className="not-open:pointer-events-none not-open:absolute not-open:inset-0 min-[68.75rem]:col-span-full"
      open={state.status !== "idle"}
    >
      <summary
        aria-label="Add staff"
        className={cn(
          buttonVariants(),
          "pointer-events-auto absolute end-4 top-4 min-h-11 min-w-11 cursor-pointer list-none md:end-6 md:px-4 [&::-webkit-details-marker]:hidden"
        )}
      >
        <UserPlus aria-hidden="true" />
        <span className="hidden md:inline">Add staff</span>
      </summary>
      <AccountForm
        action={action}
        className="border-border grid max-w-md gap-3 rounded-lg border p-4 max-md:[&_button]:min-h-11 max-md:[&_input]:min-h-11"
        state={state}
      >
        <label htmlFor={`${id}-email`}>
          Email address
          <Input
            autoComplete="off"
            id={`${id}-email`}
            name="email"
            required
            type="email"
          />
        </label>
        <label htmlFor={`${id}-first`}>
          First name (optional)
          <Input id={`${id}-first`} maxLength={100} name="first_name" />
        </label>
        <label htmlFor={`${id}-last`}>
          Last name (optional)
          <Input id={`${id}-last`} maxLength={100} name="last_name" />
        </label>
        <label htmlFor={`${id}-grade`}>
          Department and grade
          <select
            className={SELECT_CLASS}
            defaultValue=""
            id={`${id}-grade`}
            name="grade"
            required
          >
            <option value="">Choose a department and grade</option>
            {active.map((grade) => (
              <option key={grade.id} value={grade.id}>
                {grade.department_id} — {grade.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground text-sm">
          A new person gets the staff role and an invitation by email that works
          for 7 days.{" "}
          {jobRoles
            ? "You confirm the other roles of their job in the next step."
            : "Other roles are given by a Barrels administrator."}
        </p>
        <div>
          <Button disabled={pending} type="submit">
            {pending ? "Saving…" : "Add staff"}
          </Button>
        </div>
        {state.message ? (
          <p role={state.status === "error" ? "alert" : "status"}>
            {state.status === "error"
              ? state.message
              : `Done. ${state.message}`}
          </p>
        ) : null}
        {jobRoles && state.addedId ? (
          <Link
            className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
            href={`/${orgSlug}/staff/${state.addedId}/roles` as Route}
          >
            Next: see the roles of their job
          </Link>
        ) : null}
      </AccountForm>
    </details>
  );
}
