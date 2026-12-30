"use client";

import type {
  JobRole,
  JobRolesPublic,
  ResponseError,
} from "@barrelsgd/api-client";
import { useHrListDepartments } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { reportError } from "@/lib/report-error";
import { JobImport } from "./job-import";
import {
  JobRoleCheckbox,
  JobRoleGroup,
  MembershipRoleList,
} from "./job-role-lines";
import type { ReviewedJob, ReviewedJobList } from "./setup-api";
import {
  JOB_ROLES_KEY,
  readJobRoles,
  saveJobRoles,
  startJobRoles,
} from "./setup-api";
import { useListChange } from "./use-list-change";

/** Which roles each job suggests. Saving a list changes nobody's access. */
export function JobRolesSetup({ organisationId }: { organisationId: string }) {
  const query = useQuery<ReviewedJobList, ResponseError>({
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
      <JobImport organisationId={organisationId} />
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
              <JobEditor job={job} key={job.grade_id} list={list} />
            ))}
        </section>
      ))}
    </div>
  );
}

function Starter({ department, name }: { department: string; name: string }) {
  const change = useListChange();
  return (
    <div
      className="border-border bg-muted grid justify-items-start gap-2 rounded-lg border p-4 text-sm"
      ref={change.section}
      tabIndex={-1}
    >
      <p>
        There is a ready-made list for this department. It fills only the jobs
        that have no list yet. It is a draft: check each job before you confirm
        roles from it.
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
function stored(job: ReviewedJob) {
  return {
    revision: job.revision,
    includes: job.includes_grade_ids,
    // A high-risk role is always asked first, whatever the list says.
    roles: new Map(job.roles.map((role) => [role.role_id, role.ask_first])),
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

/** Never ticked in advance for a person, whatever the list says. */
function alwaysAsked(role: JobRole): boolean {
  return role.high_risk || Boolean(role.wider_than_department);
}

function JobEditor({ job, list }: { job: ReviewedJob; list: ReviewedJobList }) {
  const [draft, setDraft] = useState<ReturnType<typeof stored>>();
  const change = useListChange(() => setDraft(undefined));
  const current = draft ?? stored(job);
  const { includes, members, roles } = current;
  const edit = (fields: Partial<typeof current>) =>
    setDraft({ ...current, ...fields });
  const [open, setOpen] = useState(false);
  const others = list.jobs.filter(
    (other) =>
      other.department_id === job.department_id &&
      other.grade_id !== job.grade_id
  );
  const inactive = [...new Set([...job.includes_grade_ids, ...includes])]
    .filter((id) => !others.some((other) => other.grade_id === id))
    .map((id) => ({ grade_id: id, grade_label: `${id} (inactive)` }));
  const includeChoices = [...others, ...inactive];
  const setRole = (id: string, askFirst: boolean | null) => {
    const next = new Map(roles);
    if (askFirst === null) next.delete(id);
    else next.set(id, askFirst);
    edit({ roles: next });
  };
  // What is stored stays in its place while the reader ticks; the many others are folded.
  // They are shown as this job gives them: a choice elsewhere can work less widely.
  const listed = new Map(job.roles.map((role) => [role.role_id, role]));
  const unlisted = list.choices.filter((role) => !listed.has(role.role_id));
  const ticked = unlisted.filter((role) => roles.has(role.role_id)).length;
  const roleBox = (role: JobRole) => {
    const askFirst = roles.get(role.role_id);
    return (
      <>
        <JobRoleCheckbox
          checked={askFirst !== undefined}
          onChange={(on) =>
            setRole(role.role_id, on ? alwaysAsked(role) : null)
          }
          role={role}
        />
        {askFirst !== undefined && !alwaysAsked(role) && (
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
    <div ref={change.section} tabIndex={-1}>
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
                    revision: current.revision,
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
              {includeChoices.length > 0 && (
                <fieldset className="grid gap-1">
                  <legend className="text-sm font-medium">
                    Has everything that these jobs have
                  </legend>
                  {includeChoices.map((other) => (
                    <label
                      className="flex items-center gap-2 text-sm"
                      key={other.grade_id}
                    >
                      <input
                        checked={includes.includes(other.grade_id)}
                        onChange={(event) =>
                          edit({
                            includes: event.target.checked
                              ? [...includes, other.grade_id]
                              : includes.filter((id) => id !== other.grade_id),
                          })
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
                roles={list.choices.flatMap(
                  (role) => listed.get(role.role_id) ?? []
                )}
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
                  A job can name these as a reminder. They are given in the
                  member list, not here.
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
                          edit({
                            members: event.target.checked
                              ? [...members, role.role_key]
                              : members.filter((key) => key !== role.role_key),
                          })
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
    </div>
  );
}
