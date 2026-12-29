import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { PageAccountProvider } from "@/components/account-form";
import {
  LeaveToApprove,
  PayrollPeriod,
  RosterGaps,
} from "@/components/hr-dashboard-sections";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import {
  loadLeaveWaiting,
  loadPayrollSection,
  loadRosterCover,
} from "@/lib/hr-dashboard";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { scopeLabel } from "@/lib/organisation-scope";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Today",
};

export const dynamic = "force-dynamic";

interface OrganisationHomeProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * One organisation's HR home at `/<orgSlug>`. The slug is only honoured when it
 * is in this person's own list; anything else gets "no access to this
 * organisation", with the same wording whether or not the organisation exists.
 */
export default async function OrganisationHomePage({
  params,
}: OrganisationHomeProps) {
  const { orgSlug } = await params;
  const session = await requireSession(`/${orgSlug}`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return (
      <OrganisationPage account={session.userId}>
        <p className="text-muted-foreground" role="alert">
          We could not load this organisation just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }

  if (access.state === "no-access") {
    return (
      <OrganisationPage account={session.userId}>
        <NoAccess account={session.userId} />
      </OrganisationPage>
    );
  }

  if (access.state === "not-granted") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={access.organisations.length} />
      </OrganisationPage>
    );
  }

  const { organisation, organisations } = access;
  const [leave, payroll, cover] = await Promise.all([
    loadLeaveWaiting(session.accessToken, organisation.id),
    loadPayrollSection(session.accessToken, organisation.id),
    loadRosterCover(session.accessToken, organisation.id),
  ]);

  return (
    <PageAccountProvider account={session.userId}>
      <div className="space-y-6">
        {organisations.length > 1 ? (
          <AllOrganisationsLink count={organisations.length} />
        ) : null}
        <PageHeader
          actions={
            <Link
              className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex min-h-11 items-center rounded-md px-4 text-sm font-semibold"
              href={`/${organisation.slug}/roster` as Route}
            >
              Open the roster
            </Link>
          }
          description={`${organisation.name} · Your access: ${scopeLabel(organisation.scope)}`}
          title="Today"
        />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <LeaveToApprove
            load={leave}
            reviewHref={portalHref(env.GAA_ADMIN_APP_URL, "/hr/approvals")}
          />
          <PayrollPeriod
            load={payroll}
            payrollHref={`/${organisation.slug}/payroll`}
          />
          <RosterGaps
            load={cover}
            rosterHref={`/${organisation.slug}/roster`}
          />
        </div>
      </div>
    </PageAccountProvider>
  );
}
