"use client";

import type { HeldRole, JobRole, JobRolesPlan } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useId } from "react";
import { confirmJobRolesAction } from "@/app/[orgSlug]/staff/[userId]/roles/actions";
import { AccountForm } from "@/components/account-form";
import {
  CodeField,
  JobRoleBox,
  JobRoleGroup,
  MembershipRoleList,
} from "@/components/job-role-fields";
import { SetupMessage } from "@/components/setup-field";
import { splitPlan } from "@/lib/job-roles-form";
import type { JobRolesState } from "@/lib/job-roles-state";
import { JOB_ROLES_IDLE } from "@/lib/job-roles-state";
import { useKeptForm } from "@/lib/use-kept-form";

/**
 * What a job suggests for one person. For the job they have, somebody confirms what is
 * ticked: nothing starts or ends before that. For another job (`preview`) it only
 * shows what would change. Roles that were given by hand are listed and never touched.
 */
export function PersonRolesForm({
  orgSlug,
  plan,
  preview,
  userId,
}: {
  orgSlug: string;
  plan: JobRolesPlan;
  preview: boolean;
  userId: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<JobRolesState>(
    confirmJobRolesAction.bind(null, orgSlug, userId),
    JOB_ROLES_IDLE
  );
  const { separate, usual } = splitPlan(plan);
  const remove = plan.remove ?? [];
  const changes =
    !preview && usual.length + separate.length + remove.length > 0;
  const give = (ticked: boolean) =>
    changes
      ? (role: JobRole) => (
          <JobRoleBox
            defaultChecked={ticked}
            id={`${id}-add-${role.role_id}`}
            name="add"
            role={role}
            value={role.role_id}
          />
        )
      : undefined;
  const end = changes
    ? (role: HeldRole) => (
        <JobRoleBox
          defaultChecked
          id={`${id}-end-${role.assignment_id}`}
          name="remove"
          role={role}
          value={role.assignment_id}
        />
      )
    : undefined;
  return (
    <div className="grid max-w-2xl gap-6">
      {plan.configured ? null : (
        <p>
          Nobody has chosen roles for this job yet, so nothing is suggested.
        </p>
      )}
      <AccountForm {...form} className="grid gap-6" state={state}>
        {/* Another proposal starts the ticks again; the same one keeps them. */}
        <div className="grid gap-6" key={`${plan.grade_id}:${plan.revision}`}>
          <input name="grade" type="hidden" value={plan.grade_id} />
          <input name="revision" type="hidden" value={plan.revision ?? ""} />
          <JobRoleGroup
            hint="These end as soon as the job is saved, because it is in another department."
            roles={plan.ends_with_move ?? []}
            title="Ends with the move"
          />
          <JobRoleGroup roles={usual} title="Suggested for this job">
            {give(true)}
          </JobRoleGroup>
          <JobRoleGroup
            hint="Never ticked for you. Tick one only when this person needs it."
            roles={separate}
            title="Decide separately"
          >
            {give(false)}
          </JobRoleGroup>
          <JobRoleGroup
            hint="These came with a job. This job does not include them, or gives them only in its department."
            roles={remove}
            title={preview ? "Would be suggested to take away" : "Take away"}
          >
            {end}
          </JobRoleGroup>
        </div>
        {changes ? (
          <>
            <CodeField id={`${id}-code`} key={state.attempt} />
            <div>
              <Button className="min-h-11" type="submit">
                {pending ? "Saving…" : "Confirm the ticked roles"}
              </Button>
            </div>
          </>
        ) : null}
        <SetupMessage state={state} />
      </AccountForm>
      <JobRoleGroup roles={plan.keep ?? []} title="Has already" />
      <JobRoleGroup
        hint="Someone gave these by hand. This job does not include them, or gives them only in its department. They stay until an administrator ends them in Barrels Admin."
        roles={plan.review ?? []}
        title="Given separately"
      />
      <MembershipRoleList roles={plan.membership_roles ?? []} />
    </div>
  );
}
