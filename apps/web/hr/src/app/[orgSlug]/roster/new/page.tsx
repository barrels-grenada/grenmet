import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { ImportRosterForm, NewRosterForm } from "@/components/roster-new-forms";
import { BackLink } from "@/components/setup-screen";
import { loadRosterDepartments, loadRosterPeriods } from "@/lib/hr-roster";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith } from "@/lib/page-query";
import { todayInGrenada } from "@/lib/roster-format";
import { nextMonth, rosterMonths } from "@/lib/roster-month";

export const metadata: Metadata = { title: "New roster" };

export const dynamic = "force-dynamic";

interface NewRosterProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ department?: QueryValue }>;
}

/**
 * Start a month's roster for one department at `/<orgSlug>/roster/new?department=`,
 * empty or from a file. Shown to somebody who may change the department's roster; the
 * API decides again on each save.
 */
export default async function NewRosterPage({
  params,
  searchParams,
}: NewRosterProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "roster/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const wanted = first((await searchParams).department);
  const departments = await loadRosterDepartments(accessToken, organisation.id);
  const department = departments.ok
    ? departments.value.find((item) => item.id === wanted)
    : undefined;
  const periods = department
    ? await loadRosterPeriods(accessToken, department.id)
    : null;
  const failed =
    (!departments.ok && departments.reason === "unavailable") ||
    (periods && !periods.ok && periods.reason === "unavailable");
  let body = (
    <p className="text-muted-foreground" role="alert">
      {failed
        ? "We could not load this just now. Refresh the page to try again."
        : "You cannot make a roster for this department."}
    </p>
  );
  if (
    department &&
    periods?.ok &&
    periods.value.callerActions.includes("edit")
  ) {
    const today = todayInGrenada();
    const form = {
      departmentId: department.id,
      month: nextMonth(today),
      months: rosterMonths(today),
      orgSlug: organisation.slug,
    };
    body = (
      <>
        <p className="font-medium">{department.name}</p>
        <section aria-labelledby="empty-heading" className="space-y-3">
          <h2 className="text-lg font-semibold" id="empty-heading">
            Start an empty roster
          </h2>
          <NewRosterForm {...form} />
        </section>
        <section aria-labelledby="file-heading" className="space-y-3">
          <h2 className="text-lg font-semibold" id="file-heading">
            Import a file
          </h2>
          <ImportRosterForm {...form} />
        </section>
      </>
    );
  }
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="New roster"
      >
        <BackLink
          href={hrefWith(`/${organisation.slug}/roster`, {
            department: department?.id,
          })}
        >
          Back to the roster
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
