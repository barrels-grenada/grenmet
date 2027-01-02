import type { StaffRecord } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { StaffAccessForm } from "@/components/staff-access-form";
import { StaffRecordProblem } from "@/components/staff-record";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadPersonAccess } from "@/lib/hr-access-of-person";
import { jobRolesOffered } from "@/lib/hr-job-roles";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadStaffRecord } from "@/lib/hr-staff";
import { managesTeam } from "@/lib/hr-staff-grants";

export const metadata: Metadata = { title: "Roles and access" };

export const dynamic = "force-dynamic";

interface AccessProps {
  params: Promise<{ orgSlug: string; userId: string }>;
}

const NOT_ALLOWED =
  "Only a Barrels administrator, or an owner of this organisation, can change roles here.";
const OWN = "This is your own account. Another administrator must change it.";
const PENDING =
  "This person is waiting for approval. Approve their staff access first.";
const WITHOUT = {
  "not-allowed":
    "Tenants, visitor passes, security shifts and other organisation roles are given by an owner of the organisation.",
  "not-member":
    "This person is not in the organisation's team yet, so tenants, visitor passes, security shifts and other organisation roles cannot be given.",
  unavailable:
    "We could not load the organisation roles just now. Refresh the page to try again.",
} as const;

async function RolesOfStaff({
  accessToken,
  organisation,
  person,
  superuser,
}: {
  accessToken: string;
  organisation: { id: string; slug: string };
  person: StaffRecord;
  superuser: boolean;
}) {
  const [departments, jobRoles] = await Promise.all([
    loadSetupDepartments(accessToken, organisation.id),
    jobRolesOffered(accessToken),
  ]);
  const load = await loadPersonAccess(accessToken, {
    departments: new Map(
      departments.ok
        ? departments.departments.map((item) => [item.id, item.name])
        : []
    ),
    organisationId: organisation.id,
    superuser,
    userId: person.user_id,
  });
  if (!load) {
    return (
      <p role="alert">
        We could not load the roles just now. Refresh the page to try again.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {person.email_verified ? null : (
        <p className="bg-muted max-w-xl rounded-lg p-4 text-sm">
          This person has not confirmed their email address yet. Unless an
          administrator activated their account, they can only have ordinary
          staff access.
        </p>
      )}
      {jobRoles ? (
        <Link
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          href={`/${organisation.slug}/staff/${person.user_id}/roles` as Route}
        >
          See what their job suggests
        </Link>
      ) : null}
      {load.withoutGrants ? (
        <p className="text-muted-foreground max-w-xl text-sm">
          {WITHOUT[load.withoutGrants]}
        </p>
      ) : null}
      <StaffAccessForm
        access={load.access}
        department={
          person.department_id ? (person.department_name ?? null) : null
        }
        departmentId={person.department_id ?? null}
        key={person.user_id}
        orgSlug={organisation.slug}
        userId={person.user_id}
      />
    </div>
  );
}

/**
 * The roles of one person, at `/<orgSlug>/staff/<userId>/access`: what they have and
 * what can be given, changed on the page with an authenticator code. For superusers,
 * who alone may give more than ordinary staff access, and for the organisation's
 * owners, who give its organisation roles (the API checks every change).
 */
export default async function AccessPage({ params }: AccessProps) {
  const { orgSlug, userId } = await params;
  const gate = await openMyScreen(
    orgSlug,
    `staff/${encodeURIComponent(userId)}/access`
  );
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const mine = await loadMyPermissionKeys(accessToken);
  const superuser = mine.ok && mine.superuser === true;
  const allowed =
    superuser || (await managesTeam(accessToken, organisation.id));
  const record = allowed
    ? await loadStaffRecord(accessToken, organisation.id, userId)
    : undefined;
  const person = record?.ok ? record.record : undefined;

  let body = <p>{NOT_ALLOWED}</p>;
  if (record && !record.ok) {
    body = (
      <StaffRecordProblem orgSlug={organisation.slug} reason={record.reason} />
    );
  } else if (person?.user_id === gate.account) {
    body = <p>{OWN}</p>;
  } else if (person?.registration_pending) {
    body = <p>{PENDING}</p>;
  } else if (person) {
    body = await RolesOfStaff({
      accessToken,
      organisation,
      person,
      superuser,
    });
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Roles and access"
      >
        {person ? <p className="text-muted-foreground">{person.name}</p> : null}
        <BackLink
          href={
            person
              ? `/${organisation.slug}/staff/${person.user_id}`
              : `/${organisation.slug}/staff`
          }
        >
          {person ? "Back to the staff record" : "Back to staff"}
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
