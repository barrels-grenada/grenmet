import type { Metadata, Route } from "next";
import Link from "next/link";
import { StarterForm } from "@/components/job-roles-forms";
import { JobImport, JobRolesProblem } from "@/components/job-roles-screen";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import {
  jobRolesOffered,
  loadJobImport,
  loadJobRoles,
} from "@/lib/hr-job-roles";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { jobSummary } from "@/lib/job-roles-form";

export const metadata: Metadata = { title: "Job roles" };

export const dynamic = "force-dynamic";

interface JobRolesProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The roles each job suggests, at `/<orgSlug>/setup/job-roles` (ADR-0055). A list only
 * suggests: nobody's access changes until somebody confirms it for a person. The API
 * lets only superusers in, and only while the `job-roles` release switch is on.
 */
export default async function JobRolesPage({ params }: JobRolesProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/job-roles");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const offered = await jobRolesOffered(accessToken);
  const [load, structure, departments] = offered
    ? await Promise.all([
        loadJobRoles(accessToken, organisation.id),
        loadJobImport(accessToken, organisation.id),
        // Without the names the page still works, with the short codes.
        loadSetupDepartments(accessToken, organisation.id),
      ])
    : [];
  const names = new Map(
    departments?.ok
      ? departments.departments.map((item) => [item.id, item.name])
      : []
  );
  const list = load?.ok ? load.value : undefined;
  const ids = [...new Set(list?.jobs.map((job) => job.department_id))];

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Job roles"
      >
        <BackLink href={`/${organisation.slug}/setup`}>Back to setup</BackLink>
      </MyScreenHeader>
      {list ? null : (
        <JobRolesProblem
          reason={load && !load.ok ? load.reason : "not-granted"}
        />
      )}
      {list ? (
        <div className="space-y-8">
          <p className="text-muted-foreground max-w-2xl">
            Choose which roles each job suggests. A list only suggests: nobody’s
            access changes until an administrator confirms it for that person. A
            role cannot be limited to one airport yet.
          </p>
          {structure?.ok ? (
            <JobImport orgSlug={organisation.slug} preview={structure.value} />
          ) : (
            <p role="alert">
              The airport structure could not be compared just now.
            </p>
          )}
          {ids.map((id) => (
            <section
              aria-labelledby={`department-${id}`}
              className="space-y-3"
              key={id}
            >
              <h2 className="text-lg font-semibold" id={`department-${id}`}>
                {names.get(id) ?? id}
              </h2>
              <StarterForm
                departmentId={id}
                name={names.get(id) ?? id}
                offered={list.starter_department_ids.includes(id)}
                orgSlug={organisation.slug}
              />
              <ul className="divide-border max-w-2xl divide-y">
                {list.jobs
                  .filter((job) => job.department_id === id)
                  .map((job) => (
                    <li
                      className="flex flex-wrap items-center justify-between gap-x-4 py-1"
                      key={job.grade_id}
                    >
                      <Link
                        className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                        href={
                          `/${organisation.slug}/setup/job-roles/${encodeURIComponent(job.grade_id)}` as Route
                        }
                      >
                        {job.grade_label}
                      </Link>
                      <span className="text-muted-foreground text-sm">
                        {jobSummary(job)}
                      </span>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
          {ids.length === 0 ? (
            <p>There are no active grades yet. Add them under Grades.</p>
          ) : null}
        </div>
      ) : null}
    </OrganisationPage>
  );
}
