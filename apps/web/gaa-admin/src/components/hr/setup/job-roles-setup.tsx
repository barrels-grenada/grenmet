"use client";

import type {
  JobRole,
  JobRolesList,
  JobRolesPublic,
  ResponseError,
} from "@barrelsgd/api-client";
import { useHrListDepartments } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import {
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "@/components/users/superuser-action-error";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { invalidateKeys } from "@/lib/hr-invalidation";
import { reportError } from "@/lib/report-error";
import {
  JobRoleCheckbox,
  JobRoleGroup,
  MembershipRoleList,
} from "./job-role-lines";
import {
  JOB_ROLES_KEY,
  readJobRoles,
  saveJobRoles,
  startJobRoles,
} from "./setup-api";

/** One write of this screen: the step-up prompt, the words after it and the new read. */
function useListChange() {
  const queryClient = useQueryClient();
  const stepUp = useStepUpRetry();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function run(
    change: () => Promise<{ message: string }>,
    what: string,
    afterCode = false
  ) {
    setBusy(true);
    setMessage("");
    try {
      const { message: text } = await change();
      toast.success(`${what}: ${text}`);
      void invalidateKeys(queryClient, [JOB_ROLES_KEY]);
    } catch (error) {
      if (isStepUpRequired(error)) {
        if (afterCode) setMessage(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => void run(change, what, true));
      } else if (isRefusal(error)) setMessage(hrApiErrorMessage(error));
      else {
        reportError(error, "job-roles-save");
        setMessage(notKnownMessage("this was saved", "this list"));
        void invalidateKeys(queryClient, [JOB_ROLES_KEY]);
      }
    } finally {
      setBusy(false);
    }
  }
  return {
    locked: busy || stepUp.waiting,
    message,
    prompt: stepUp.prompt,
    run,
  };
}

/** Which roles each job suggests. Saving a list changes nobody's access. */
export function JobRolesSetup({ organisationId }: { organisationId: string }) {
  const query = useQuery<JobRolesList, ResponseError>({
    queryKey: [...JOB_ROLES_KEY, "list", organisationId],
    queryFn: () => readJobRoles(organisationId),
  });
  const names = useHrListDepartments({
    query: { organisation_id: organisationId },
  });
  // Without the names the page still works, with the short codes.
  const nameOf = (id: string) =>
    names.data?.data.find((department) => department.id === id)?.name ?? id;
  useEffect(() => {
    if (query.error) reportError(query.error, "job-roles");
  }, [query.error]);
  if (query.isPending) return <p role="status">Loading job roles…</p>;
  if (!query.data) {
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert">Job roles could not be loaded.</p>
        <Button onClick={() => void query.refetch()} variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  const list = query.data;
  const departments = [...new Set(list.jobs.map((job) => job.department_id))];
  return (
    <div className="grid gap-6">
      <p className="text-sm">
        Choose which roles each job suggests. A list only suggests: nobody’s
        access changes until a superuser confirms it for that person. A role
        cannot be limited to one airport yet.
      </p>
      {departments.map((department) => (
        <section
          aria-label={nameOf(department)}
          className="grid gap-3"
          key={department}
        >
          <h3 className="font-medium">{nameOf(department)}</h3>
          {list.starter_department_ids.includes(department) && (
            <Starter department={department} name={nameOf(department)} />
          )}
          {list.jobs
            .filter((job) => job.department_id === department)
            .map((job) => (
              <JobEditor
                job={job}
                // What is stored has changed, so the boxes start again.
                key={`${job.grade_id}:${JSON.stringify(stored(job))}`}
                list={list}
              />
            ))}
        </section>
      ))}
    </div>
  );
}

function Starter({ department, name }: { department: string; name: string }) {
  const change = useListChange();
  return (
    <div className="border-border bg-muted grid justify-items-start gap-2 rounded-lg border p-4 text-sm">
      <p>
        There is a ready-made list for this department. It fills only the jobs
        that have no list yet.
      </p>
      <Button
        disabled={change.locked}
        onClick={() => void change.run(() => startJobRoles(department), name)}
        type="button"
        variant="outline"
      >
        Use the ready-made list
      </Button>
      {change.message && <p role="alert">{change.message}</p>}
      {change.prompt}
    </div>
  );
}

/** The part of a job that this screen changes. */
function stored(job: JobRolesPublic) {
  return {
    includes: job.includes_grade_ids,
    // A high-risk role is always asked first, whatever the list says.
    roles: job.roles.map((role) => [role.role_id, role.ask_first] as const),
    members: job.membership_roles.map((role) => role.role_key),
  };
}

function summary(job: JobRolesPublic): string {
  const all = [
    ...job.roles,
    ...(job.included_roles ?? []),
    ...job.membership_roles,
    ...(job.included_membership_roles ?? []),
  ].length;
  if (all === 0) return "ordinary staff access only";
  return all === 1 ? "1 role" : `${all} roles`;
}

function JobEditor({ job, list }: { job: JobRolesPublic; list: JobRolesList }) {
  const change = useListChange();
  const [includes, setIncludes] = useState(job.includes_grade_ids);
  const [roles, setRoles] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(stored(job).roles)
  );
  const [members, setMembers] = useState(stored(job).members);
  const [open, setOpen] = useState(false);
  const others = list.jobs.filter(
    (other) =>
      other.department_id === job.department_id &&
      other.grade_id !== job.grade_id
  );
  const setRole = (id: string, askFirst: boolean | null) =>
    setRoles((current) => {
      const next = new Map(current);
      if (askFirst === null) next.delete(id);
      else next.set(id, askFirst);
      return next;
    });
  // What is stored stays in its place while the reader ticks; the many others are folded.
  const listed = new Set(job.roles.map((role) => role.role_id));
  const unlisted = list.choices.filter((role) => !listed.has(role.role_id));
  const ticked = unlisted.filter((role) => roles.has(role.role_id)).length;
  const roleBox = (role: JobRole) => {
    const askFirst = roles.get(role.role_id);
    return (
      <>
        <JobRoleCheckbox
          checked={askFirst !== undefined}
          onChange={(on) => setRole(role.role_id, on ? role.high_risk : null)}
          role={role}
        />
        {askFirst !== undefined && !role.high_risk && (
          <label className="ml-6 flex items-center gap-2 text-sm">
            <input
              checked={askFirst}
              onChange={(event) => setRole(role.role_id, event.target.checked)}
              type="checkbox"
            />
            Decide {role.name} for each person
          </label>
        )}
      </>
    );
  };
  return (
    <details
      className="border-border rounded-lg border p-4"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer">
        <span className="font-medium">{job.grade_label}</span>: {summary(job)}
      </summary>
      {open && (
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void change.run(
              () =>
                saveJobRoles(job.grade_id, {
                  includes_grade_ids: includes,
                  membership_role_keys: members,
                  roles: [...roles].map(([role_id, ask_first]) => ({
                    role_id,
                    ask_first,
                  })),
                }),
              job.grade_label
            );
          }}
        >
          <fieldset className="grid min-w-0 gap-4" disabled={change.locked}>
            {others.length > 0 && (
              <fieldset className="grid gap-1">
                <legend className="text-sm font-medium">
                  Has everything that these jobs have
                </legend>
                {others.map((other) => (
                  <label
                    className="flex items-center gap-2 text-sm"
                    key={other.grade_id}
                  >
                    <input
                      checked={includes.includes(other.grade_id)}
                      onChange={(event) =>
                        setIncludes((ids) =>
                          event.target.checked
                            ? [...ids, other.grade_id]
                            : ids.filter((id) => id !== other.grade_id)
                        )
                      }
                      type="checkbox"
                    />
                    {other.grade_label}
                  </label>
                ))}
              </fieldset>
            )}
            <JobRoleGroup
              roles={job.included_roles ?? []}
              title="Comes from those jobs now"
            />
            <MembershipRoleList roles={job.included_membership_roles ?? []} />
            <JobRoleGroup
              hint="High-risk roles are never ticked in advance for a person."
              roles={list.choices.filter((role) => listed.has(role.role_id))}
              title="Roles this job adds"
            >
              {roleBox}
            </JobRoleGroup>
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                {listed.size > 0 ? "Other roles" : "Roles to choose from"} (
                {unlisted.length}
                {ticked > 0 && `, ${ticked} ticked`})
              </summary>
              <div className="mt-2">
                <JobRoleGroup
                  hint="High-risk roles are never ticked in advance for a person."
                  roles={unlisted}
                  title="Not in this list yet"
                >
                  {roleBox}
                </JobRoleGroup>
              </div>
            </details>
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                Roles from the organisation’s member list ({members.length})
              </summary>
              <p className="text-muted-foreground my-2 text-sm">
                A job can name these as a reminder. They are given in the member
                list, not here.
              </p>
              <div className="grid gap-1">
                {list.membership_choices.map((role) => (
                  <label
                    className="flex items-center gap-2 text-sm"
                    key={role.role_key}
                  >
                    <input
                      checked={members.includes(role.role_key)}
                      onChange={(event) =>
                        setMembers((keys) =>
                          event.target.checked
                            ? [...keys, role.role_key]
                            : keys.filter((key) => key !== role.role_key)
                        )
                      }
                      type="checkbox"
                    />
                    {role.label} ({role.role_key})
                  </label>
                ))}
              </div>
            </details>
            <div>
              <Button type="submit">Save list</Button>
            </div>
          </fieldset>
          {change.message && <p role="alert">{change.message}</p>}
        </form>
      )}
      {change.prompt}
    </details>
  );
}
