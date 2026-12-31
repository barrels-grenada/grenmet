import type {
  GradeSetup,
  JobRolesPlan,
  StaffRecord,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { JobRolesProblem } from "@/components/job-roles-screen";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PersonRolesForm } from "@/components/person-roles-form";
import { SELECT_CLASS } from "@/components/setup-field";
import { BackLink } from "@/components/setup-screen";
import { jobRolesOffered, loadJobRolesPlan } from "@/lib/hr-job-roles";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";

export const metadata: Metadata = { title: "Roles for a job" };

export const dynamic = "force-dynamic";

interface PersonRolesProps {
  params: Promise<{ orgSlug: string; userId: string }>;
  searchParams?: Promise<{ grade?: string | string[] }>;
}

const NOT_STAFF = "This person is not on the staff of this organisation.";
const NO_GRADE = "This person has no grade yet. Choose one on their record.";

const BLOCKED: Record<NonNullable<JobRolesPlan["blocked"]>, string> = {
  not_employed:
    "This person is not employed here now, so their job suggests nothing.",
  own_access:
    "This is your own account. Another administrator must confirm your roles.",
  platform_account:
    "This is a platform account. It can already do everything, so a job suggests nothing for it.",
};

/** The other jobs of the organisation, to see what one of them would change. */
function OtherJob({
  grades,
  names,
  shown,
}: {
  grades: GradeSetup[];
  names: ReadonlyMap<string, string>;
  /** The job on the page; undefined when that job is switched off. */
  shown: string | undefined;
}) {
  if (!grades.some((grade) => grade.id !== shown)) {
    return null;
  }
  const options = grades
    .map((grade) => {
      const department = names.get(grade.department_id);
      return {
        id: grade.id,
        label: department ? `${department}: ${grade.label}` : grade.label,
      };
    })
    .sort((one, other) => one.label.localeCompare(other.label));
  return (
    <form className="grid max-w-md gap-3 border-t pt-6" method="get">
      <label htmlFor="other-grade">
        See what another job would change
        <select
          className={SELECT_CLASS}
          defaultValue={shown ?? ""}
          id="other-grade"
          key={shown ?? ""}
          name="grade"
          required
        >
          {shown ? null : <option value="">Choose a job</option>}
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <div>
        <Button className="min-h-11" type="submit" variant="outline">
          Show
        </Button>
      </div>
    </form>
  );
}

/** One person who is on the staff here. `asked` is a job from the address, not checked yet. */
async function PersonRoles({
  accessToken,
  asked,
  organisation,
  person,
}: {
  accessToken: string;
  asked: string | string[] | undefined;
  organisation: { id: string; slug: string };
  person: StaffRecord;
}) {
  const [grades, departments] = await Promise.all([
    loadOrganisationGrades(accessToken, organisation.id),
    loadSetupDepartments(accessToken, organisation.id),
  ]);
  const active = grades.ok
    ? grades.grades.filter((grade) => grade.is_active)
    : [];
  const names = new Map(
    departments.ok
      ? departments.departments.map((item) => [item.id, item.name])
      : []
  );
  // Only a job of this organisation is looked up.
  const other = active.find(
    (grade) => grade.id === asked && grade.id !== person.grade_id
  );
  const gradeId = other?.id ?? person.grade_id;
  if (!gradeId) {
    return <p>{NO_GRADE}</p>;
  }
  const own = grades.ok
    ? grades.grades.find((grade) => grade.id === person.grade_id)
    : undefined;
  if (own && !own.is_active && !other) {
    return (
      <div className="space-y-6">
        <p>
          {`Their job, ${own.label}, is switched off, so it suggests no roles. The roles they have stay as they are. Choose another job on their record, or switch this one on again under Grades.`}
        </p>
        <OtherJob grades={active} names={names} shown={undefined} />
      </div>
    );
  }
  const load = await loadJobRolesPlan(accessToken, gradeId, person.user_id);
  if (!load.ok) {
    return <JobRolesProblem reason={load.reason} />;
  }
  const plan = load.value;
  return (
    <div className="space-y-6">
      <p>
        {other
          ? `What would change with ${plan.grade_label} as their job. This is a preview: nothing is saved here.`
          : `Their job is ${plan.grade_label}. Nothing starts or ends before you confirm it.`}
      </p>
      {person.email_verified ? null : (
        <p className="bg-muted max-w-xl rounded-lg p-4 text-sm">
          This person has not confirmed their email address yet. Unless an
          administrator activated their account, they can only have ordinary
          staff access: come back to give them these roles once they have signed
          in.
        </p>
      )}
      {plan.blocked ? (
        <p>{BLOCKED[plan.blocked]}</p>
      ) : (
        // Not keyed on their own job: when that changed in another tab, the form stays
        // and says so.
        <PersonRolesForm
          key={`${person.user_id}:${other?.id ?? "own"}`}
          orgSlug={organisation.slug}
          plan={plan}
          preview={Boolean(other)}
          userId={person.user_id}
        />
      )}
      <OtherJob grades={active} names={names} shown={gradeId} />
    </div>
  );
}

/**
 * The roles of a person's job, at `/<orgSlug>/staff/<userId>/roles` (ADR-0055).
 * `?grade=` only shows what another job of this organisation would change.
 */
export default async function PersonRolesPage({
  params,
  searchParams,
}: PersonRolesProps) {
  const { orgSlug, userId } = await params;
  const gate = await openMyScreen(
    orgSlug,
    `staff/${encodeURIComponent(userId)}/roles`
  );
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const record = (await jobRolesOffered(accessToken))
    ? await loadStaffRecord(accessToken, organisation.id, userId)
    : undefined;
  const person = record?.ok ? record.record : undefined;

  let body = <JobRolesProblem reason="not-granted" />;
  if (person) {
    body = await PersonRoles({
      accessToken,
      asked: (await searchParams)?.grade,
      organisation,
      person,
    });
  } else if (record && !record.ok) {
    body =
      record.reason === "unavailable" ? (
        <JobRolesProblem reason="unavailable" />
      ) : (
        <p>{NOT_STAFF}</p>
      );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={person ? `Roles of ${person.name}` : "Roles for a job"}
      >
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
