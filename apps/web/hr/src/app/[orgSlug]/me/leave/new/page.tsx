import type { Metadata, Route } from "next";
import Link from "next/link";
import type { SignatureChoice } from "@/components/leave-request-form";
import { LeaveRequestForm } from "@/components/leave-request-form";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import type { CoApproverLoad } from "@/lib/hr-co-approvers";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import type { HrSession } from "@/lib/session";
import { requireSession } from "@/lib/session";

/** Where the person saves a signature until this app has its own screen. */
const SIGNATURE_PORTAL_PATH = "/profile?tab=signature";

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
      {await renderBody(load, organisation.slug, session)}
    </OrganisationPage>
  );
}

async function renderBody(
  load: Awaited<ReturnType<typeof loadMyEmployment>>,
  orgSlug: string,
  session: HrSession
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
  const [signatureLoad, coApproverLoad] = await Promise.all([
    loadMySignature(session.accessToken),
    loadCoApproverChoices(
      session.accessToken,
      load.employment.department_id,
      session.userId
    ),
  ]);
  return (
    <LeaveRequestForm
      coApprovers={coApproverChoices(coApproverLoad)}
      departmentName={load.employment.department_name}
      noteRequiredTypes={load.employment.leave_note_required_types}
      orgSlug={orgSlug}
      signature={signatureChoice(signatureLoad)}
      signatureHref={portalHref(env.GAA_ADMIN_APP_URL, SIGNATURE_PORTAL_PATH)}
    />
  );
}

function signatureChoice(
  load: Awaited<ReturnType<typeof loadMySignature>>
): SignatureChoice {
  if (!load.ok) {
    return { state: "unavailable" };
  }
  if (!load.signature) {
    return { state: "missing" };
  }
  return {
    state: "saved",
    imageDataUrl: load.signature.image_data_url,
    version: load.signature.version,
  };
}

function coApproverChoices(load: CoApproverLoad) {
  if (load.ok) {
    return { state: "ready" as const, choices: load.choices };
  }
  return { state: load.reason };
}
