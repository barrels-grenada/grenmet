"use client";

import type {
  JobImportDepartment,
  JobRole,
  JobRolesList,
  JobRolesPublic,
  TypedJob,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useId } from "react";
import {
  importJobsAction,
  saveJobRolesAction,
  startJobRolesAction,
} from "@/app/[orgSlug]/setup/job-roles/actions";
import { AccountForm } from "@/components/account-form";
import {
  CodeField,
  JobRoleBox,
  JobRoleGroup,
  MembershipRoleList,
} from "@/components/job-role-fields";
import { SetupMessage } from "@/components/setup-field";
import { alwaysAsked, askedValue } from "@/lib/job-roles-form";
import type { JobRolesState } from "@/lib/job-roles-state";
import { JOB_ROLES_IDLE } from "@/lib/job-roles-state";
import { useKeptForm } from "@/lib/use-kept-form";

const HIGH_RISK = "High-risk roles are never ticked in advance for a person.";
const count = (n: number) => (n === 1 ? "1 job" : `${n} jobs`);
const names = (jobs: readonly TypedJob[]) =>
  jobs.map((job) => `${job.label} (${job.code})`).join(", ");

/** Which roles one job suggests. Saving it changes nobody's access. */
export function JobForm({
  job,
  list,
  orgSlug,
}: {
  job: JobRolesPublic;
  list: JobRolesList;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<JobRolesState>(
    saveJobRolesAction.bind(null, orgSlug),
    JOB_ROLES_IDLE
  );
  const others = list.jobs.filter(
    (other) =>
      other.department_id === job.department_id &&
      other.grade_id !== job.grade_id
  );
  const included = [
    ...others,
    ...job.includes_grade_ids
      .filter((gone) => !others.some((other) => other.grade_id === gone))
      .map((gone) => ({ grade_id: gone, grade_label: `${gone} (inactive)` })),
  ];
  // Shown as this job gives them: a choice elsewhere can work less widely.
  const listed = new Map(job.roles.map((role) => [role.role_id, role]));
  const unlisted = list.choices.filter((role) => !listed.has(role.role_id));
  const members = new Set(job.membership_roles.map((role) => role.role_key));
  const box = (role: JobRole) => (
    <JobRoleBox
      defaultChecked={listed.has(role.role_id)}
      id={`${id}-${role.role_id}`}
      name="role"
      role={role}
      value={role.role_id}
    >
      {alwaysAsked(role) ? (
        // The API keeps such a role apart whatever is sent; this says the same.
        <input name="ask" type="hidden" value={role.role_id} />
      ) : (
        // Shown only while the role is ticked, by style alone, so also with scripts off.
        <label className="hidden min-h-11 items-center gap-2 group-has-[input[name=role]:checked]/role:flex">
          <input
            className="size-4"
            defaultChecked={listed.get(role.role_id)?.ask_first ?? false}
            name="ask"
            type="checkbox"
            value={role.role_id}
          />
          Decide {role.name} for each person
        </label>
      )}
    </JobRoleBox>
  );
  return (
    <AccountForm {...form} className="grid max-w-2xl gap-6" state={state}>
      <input name="grade" type="hidden" value={job.grade_id} />
      {/* What is stored is the key: a list that somebody else changed starts anew. */}
      <div className="grid gap-6" key={job.revision}>
        <input name="revision" type="hidden" value={job.revision ?? ""} />
        {included.length > 0 ? (
          <fieldset className="grid">
            <legend className="font-semibold">
              Has everything that these jobs have
            </legend>
            {included.map((other) => (
              <label
                className="flex min-h-11 items-center gap-3 text-sm"
                key={other.grade_id}
              >
                <input
                  className="size-4"
                  defaultChecked={job.includes_grade_ids.includes(
                    other.grade_id
                  )}
                  name="includes"
                  type="checkbox"
                  value={other.grade_id}
                />
                {other.grade_label}
              </label>
            ))}
          </fieldset>
        ) : null}
        <JobRoleGroup
          roles={job.included_roles ?? []}
          title="Comes from those jobs now"
        />
        <MembershipRoleList roles={job.included_membership_roles ?? []} />
        <JobRoleGroup
          hint={HIGH_RISK}
          roles={job.roles}
          title="Roles this job adds"
        >
          {box}
        </JobRoleGroup>
        <details>
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">
            {listed.size > 0 ? "Other roles" : "Roles to choose from"} (
            {unlisted.length})
          </summary>
          <JobRoleGroup
            hint={HIGH_RISK}
            roles={unlisted}
            title="Not in this list yet"
          >
            {box}
          </JobRoleGroup>
        </details>
        <details>
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">
            Roles from the organisation’s member list ({members.size})
          </summary>
          <p className="text-muted-foreground my-2 text-sm">
            A job can name these as a reminder. They are given in the member
            list, not here.
          </p>
          {list.membership_choices.map((role) => (
            <label
              className="flex min-h-11 items-center gap-3 text-sm"
              key={role.role_key}
            >
              <input
                className="size-4"
                defaultChecked={members.has(role.role_key)}
                name="member"
                type="checkbox"
                value={role.role_key}
              />
              {role.label}
            </label>
          ))}
        </details>
      </div>
      <CodeField id={`${id}-code`} key={state.attempt} />
      <div>
        <Button className="min-h-11" type="submit">
          {pending ? "Saving…" : "Save list"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/**
 * Fills only the jobs of a department that have no list yet. Stays in place, with
 * nothing but its answer, once the list is used: the answer lives in this form.
 */
export function StarterForm({
  departmentId,
  name,
  offered,
  orgSlug,
}: {
  departmentId: string;
  name: string;
  offered: boolean;
  orgSlug: string;
}) {
  const id = useId();
  const { form, state } = useKeptForm<JobRolesState>(
    startJobRolesAction.bind(null, orgSlug),
    JOB_ROLES_IDLE
  );
  if (!offered) {
    return <SetupMessage state={state} />;
  }
  return (
    <AccountForm
      {...form}
      className="bg-muted grid max-w-2xl gap-3 rounded-lg p-4 text-sm"
      state={state}
    >
      <input name="department" type="hidden" value={departmentId} />
      <p>
        There is a ready-made list for this department. It fills only the jobs
        that have no list yet. It is a draft: check each job before you confirm
        roles from it.
      </p>
      <CodeField id={`${id}-code`} key={state.attempt} />
      <div>
        <Button
          aria-label={`Use the ready-made list for ${name}`}
          className="min-h-11"
          type="submit"
          variant="outline"
        >
          Use the ready-made list
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/**
 * Adds jobs of the airport structure; never changes one that somebody typed. A
 * department that lacks nothing any more shows only the answer to its last press.
 */
export function JobImportForm({
  department,
  orgSlug,
}: {
  department: JobImportDepartment;
  orgSlug: string;
}) {
  const { form, pending, state } = useKeptForm<JobRolesState>(
    importJobsAction.bind(null, orgSlug),
    JOB_ROLES_IDLE
  );
  const questions = department.missing.filter(
    (job) => job.maybe_same.length > 0
  ).length;
  if (department.missing.length === 0) {
    const message = state.message && `${department.name}: ${state.message}`;
    return <SetupMessage state={{ ...state, message }} />;
  }
  return (
    <details open={state.message ? true : undefined}>
      <summary className="min-h-11 cursor-pointer py-2">
        <span className="font-medium">{department.name}</span>:{" "}
        {count(department.missing.length)} missing
        {questions > 0 ? `, ${questions} to check` : ""}
      </summary>
      <AccountForm {...form} className="grid max-w-2xl gap-3" state={state}>
        <input
          name="department"
          type="hidden"
          value={department.department_id}
        />
        <fieldset
          className="grid min-w-0"
          key={department.missing.map((job) => job.code).join()}
        >
          <legend className="font-semibold">Jobs to add</legend>
          {department.missing.map((job) => (
            <label
              className="flex min-h-11 items-start gap-3 py-2 text-sm"
              key={job.code}
            >
              <input
                className="mt-0.5 size-4 shrink-0"
                // A job that may be here under another code is a question.
                defaultChecked={job.maybe_same.length === 0}
                name="job"
                type="checkbox"
                value={job.code}
              />
              <input name="asked" type="hidden" value={askedValue(job)} />
              <span className="min-w-0 wrap-anywhere">
                {job.label}{" "}
                <span className="text-muted-foreground">({job.code})</span>
                {job.maybe_same.length > 0 ? (
                  <span className="block">
                    Is this the same job as {names(job.maybe_same)}? Tick it
                    only if it is another one.
                  </span>
                ) : null}
              </span>
            </label>
          ))}
        </fieldset>
        <div>
          <Button
            aria-label={`Add the ticked jobs to ${department.name}`}
            className="min-h-11"
            type="submit"
          >
            {pending ? "Adding…" : "Add the ticked jobs"}
          </Button>
        </div>
        {department.switched_off.length > 0 ? (
          <p className="text-sm">
            Switched off here, and left so: {names(department.switched_off)}.
          </p>
        ) : null}
        {department.not_in_structure.length > 0 ? (
          <p className="text-sm">
            Only here, not in the structure, and left as they are:{" "}
            {names(department.not_in_structure)}.
          </p>
        ) : null}
        <SetupMessage state={state} />
      </AccountForm>
    </details>
  );
}
