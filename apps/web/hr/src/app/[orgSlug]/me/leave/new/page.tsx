import type { Metadata, Route } from "next";
import Link from "next/link";
import { LeaveRequestForm } from "@/components/leave-request-form";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Request leave",
};

export const dynamic = "force-dynamic";

interface RequestLeaveProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The staff leave request form, at `/<orgSlug>/me/leave/new`. The slug is
 * checked first; the department shown is the person's own, from
 * `GET /hr/me/employment`. Signature and co-approvers are not asked yet (#2273).
 */
export default async function RequestLeavePage({ params }: RequestLeaveProps) {
  const { orgSlug } = await params;
  const session = await requireSession(`/${orgSlug}/me/leave/new`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return (
      <OrganisationPage>
        <p className="text-muted-foreground" role="alert">
          We could not load this organisation just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }
  if (access.state === "no-access") {
    return (
      <OrganisationPage>
        <NoAccess />
      </OrganisationPage>
    );
  }
  if (access.state === "not-granted") {
    return (
      <OrganisationPage>
        <NotGrantedOrganisation count={access.organisations.length} />
      </OrganisationPage>
    );
  }

  const { organisation, organisations } = access;
  const load = await loadMyEmployment(session.accessToken, organisation.id);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage>
      <AllOrganisationsLink count={organisations.length} />
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm font-medium">
          {organisation.name}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Request leave</h1>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${organisation.slug}/me/leave` as Route}
        >
          Back to my leave
        </Link>
      </header>
      {renderBody(load, organisation.slug)}
    </OrganisationPage>
  );
}

function renderBody(
  load: Awaited<ReturnType<typeof loadMyEmployment>>,
  orgSlug: string
) {
  if (!load.ok) {
    if (load.reason === "not-employed") {
      return (
        <p className="text-muted-foreground">
          You have no current employment record in this organisation, so you
          cannot request leave here.
        </p>
      );
    }
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your employment record just now. Refresh the page to
        try again.
      </p>
    );
  }
  if (!load.employment.department_id) {
    return (
      <p className="text-muted-foreground">
        Your employment record has no department yet, so you cannot request
        leave. Ask HR to add one.
      </p>
    );
  }
  return (
    <LeaveRequestForm
      departmentName={load.employment.department_name}
      orgSlug={orgSlug}
    />
  );
}
