import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JobForm } from "@/components/job-roles-forms";
import { JobRolesProblem } from "@/components/job-roles-screen";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { jobRolesOffered, loadJobRoles } from "@/lib/hr-job-roles";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Roles of a job" };

export const dynamic = "force-dynamic";

interface JobProps {
  params: Promise<{ gradeId: string; orgSlug: string }>;
}

/** The list of one job, at `/<orgSlug>/setup/job-roles/<gradeId>`. */
export default async function JobPage({ params }: JobProps) {
  const { gradeId: raw, orgSlug } = await params;
  const gradeId = decodeParam(raw);
  if (gradeId === null) {
    notFound();
  }
  const gate = await openMyScreen(
    orgSlug,
    `setup/job-roles/${encodeURIComponent(gradeId)}`
  );
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = (await jobRolesOffered(accessToken))
    ? await loadJobRoles(accessToken, organisation.id)
    : undefined;
  const job = load?.ok
    ? load.value.jobs.find((item) => item.grade_id === gradeId)
    : undefined;

  let body = <p>This job is not in this organisation, or it is not active.</p>;
  if (!load?.ok) {
    body = <JobRolesProblem reason={load ? load.reason : "not-granted"} />;
  } else if (job) {
    body = (
      <JobForm
        job={job}
        key={job.grade_id}
        list={load.value}
        orgSlug={organisation.slug}
      />
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={job?.grade_label ?? "Roles of a job"}
      >
        <BackLink href={`/${organisation.slug}/setup/job-roles`}>
          Back to job roles
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
