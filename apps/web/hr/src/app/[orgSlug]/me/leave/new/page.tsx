import type { Metadata, Route } from "next";
import Link from "next/link";
import { leaveFormBody } from "@/components/leave-form-body";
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
 * `GET /hr/me/employment`. The person signs with their saved signature
 * (`GET /hr/signature/me`) and may name co-approvers from their own department
 * (`GET /hr/departments/{id}/members`, checked by the API).
 */
export default async function RequestLeavePage({ params }: RequestLeaveProps) {
  const { orgSlug } = await params;
  const session = await requireSession(`/${orgSlug}/me/leave/new`);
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
  const load = await loadMyEmployment(session.accessToken, organisation.id);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage account={session.userId}>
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
      {await leaveFormBody({ load, orgSlug: organisation.slug, session })}
    </OrganisationPage>
  );
}
