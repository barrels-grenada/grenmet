import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades, loadOrganisationStaff } from "@/lib/hr-staff";
import { SETUP_GROUPS, type SetupSection } from "@/lib/setup-sections";

export const metadata: Metadata = {
  title: "HR setup",
};

export const dynamic = "force-dynamic";

interface SetupProps {
  params: Promise<{ orgSlug: string }>;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/**
 * HR setup at `/<orgSlug>/setup`: a short list of jobs in the order a new
 * organisation needs them, each with what is already set up. The API decides
 * who may see it (`hr.setup.manage` in the organisation); a person without it
 * gets one plain sentence, never an empty setup.
 */
export default async function SetupPage({ params }: SetupProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [departments, grades, staff] = await Promise.all([
    loadSetupDepartments(accessToken, organisation.id),
    loadOrganisationGrades(accessToken, organisation.id),
    loadOrganisationStaff(accessToken, organisation.id),
  ]);

  if (!departments.ok && departments.reason === "not-found") {
    return (
      <OrganisationPage>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  if (!departments.ok && departments.reason === "not-admin") {
    return (
      <OrganisationPage>
        <MyScreenHeader
          count={organisations.length}
          organisationName={organisation.name}
          title="HR setup"
        />
        <p className="text-muted-foreground">
          HR setup is for HR administrators of this organisation. If you need
          it, ask your organisation&apos;s HR administrator.
        </p>
      </OrganisationPage>
    );
  }

  const status: Record<string, string | undefined> = {
    departments: departments.ok
      ? plural(departments.departments.length, "department", "departments")
      : undefined,
    grades: grades.ok
      ? plural(
          grades.grades.filter((grade) => grade.is_active).length,
          "active grade",
          "active grades"
        )
      : undefined,
    staff: staff.ok
      ? plural(staff.staff.length, "staff record", "staff records")
      : undefined,
  };

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="HR setup"
      >
        <p className="text-muted-foreground text-sm">
          Work down the list. Each job shows what is already set up.
        </p>
      </MyScreenHeader>
      {SETUP_GROUPS.map((group) => (
        <section
          aria-labelledby={`setup-${group.id}`}
          className="space-y-3"
          key={group.id}
        >
          <h2 className="text-lg font-semibold" id={`setup-${group.id}`}>
            {group.label}
          </h2>
          <ul className="space-y-4">
            {group.sections.map((section) => (
              <li className="space-y-1" key={section.id}>
                <SectionLink orgSlug={organisation.slug} section={section} />
                <p className="text-muted-foreground text-sm">
                  {section.description}
                </p>
                {status[section.id] ? (
                  <p className="text-sm">{status[section.id]}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-muted-foreground text-sm">
        Payroll, forms, training, parking and reports are under{" "}
        <Link
          className="underline underline-offset-4"
          href={`/${organisation.slug}/advanced` as Route}
        >
          Advanced
        </Link>
        .
      </p>
    </OrganisationPage>
  );
}

function SectionLink({
  orgSlug,
  section,
}: {
  orgSlug: string;
  section: SetupSection;
}) {
  const className =
    "inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline";
  if (section.nativePath) {
    return (
      <Link
        className={className}
        href={`/${orgSlug}/${section.nativePath}` as Route}
      >
        {section.label}
      </Link>
    );
  }
  const href = portalHref(env.GAA_ADMIN_APP_URL, section.portalPath ?? "");
  if (!href) {
    return <span className="font-medium">{section.label}</span>;
  }
  return (
    <a className={className} href={href}>
      {section.label} (opens in the staff portal)
    </a>
  );
}
