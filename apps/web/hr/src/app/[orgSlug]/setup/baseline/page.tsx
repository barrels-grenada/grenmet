import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadOrganisationStaff } from "@/lib/hr-staff";
import { formatRecordDate, NOT_SET } from "@/lib/my-record-format";

export const metadata: Metadata = { title: "Staff baseline" };

export const dynamic = "force-dynamic";

interface BaselineProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Staff baseline at `/<orgSlug>/setup/baseline`: each person's service dates
 * and probation, with a link to set them and their opening leave balances.
 * The API decides who may see it (`hr.setup.manage`).
 */
export default async function SetupBaselinePage({ params }: BaselineProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/baseline");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadOrganisationStaff(accessToken, organisation.id);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Staff baseline"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
      </MyScreenHeader>
      {load.ok && load.staff.length === 0 ? (
        <p className="text-muted-foreground">No staff records yet.</p>
      ) : null}
      {load.ok && load.staff.length > 0 ? (
        <ul className="space-y-3">
          {load.staff.map((person) => (
            <li key={person.user_id}>
              <Link
                className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                href={
                  `/${organisation.slug}/setup/baseline/${person.user_id}` as Route
                }
              >
                {person.name}
              </Link>
              <p className="text-muted-foreground text-sm">
                Started{" "}
                {person.start_date
                  ? formatRecordDate(person.start_date)
                  : NOT_SET}
                . Probation ends{" "}
                {person.probation_end_date
                  ? formatRecordDate(person.probation_end_date)
                  : NOT_SET}
                .
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {load.ok ? null : <SetupLoadProblem noun="Staff" reason={load.reason} />}
    </OrganisationPage>
  );
}
