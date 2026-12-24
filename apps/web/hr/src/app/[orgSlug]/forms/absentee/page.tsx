import type { Metadata, Route } from "next";
import Link from "next/link";
import { AbsenteeReportForm } from "@/components/absentee-report-form";
import type { SignatureChoice } from "@/components/leave-request-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyShifts } from "@/lib/hr-my-shifts";
import { loadMySignature } from "@/lib/hr-my-signature";
import type { MyShifts } from "@/lib/my-shifts";
import { todayInGrenada } from "@/lib/roster-format";

/** Where the person saves a signature until this app has its own screen. */
const SIGNATURE_PORTAL_PATH = "/profile?tab=signature";

export const metadata: Metadata = {
  title: "Absentee report",
};

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The absentee report form at `/<orgSlug>/forms/absentee`. The slug is checked
 * first; the department shown is the person's own (`GET /hr/me/employment`) and
 * the report is filed for the signed-in person only. They sign with their saved
 * signature (`GET /hr/signature/me`). Reading and approving reports stay in the
 * portal.
 */
export default async function AbsenteeReportPage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms/absentee");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const today = todayInGrenada();
  const [employment, signatureLoad, shifts] = await Promise.all([
    loadMyEmployment(accessToken, organisation.id),
    loadMySignature(accessToken),
    loadMyShifts(accessToken, today),
  ]);

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Absentee report"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${organisation.slug}/forms` as Route}
        >
          Back to HR forms
        </Link>
      </MyScreenHeader>
      {renderBody(employment, signatureLoad, organisation.slug, {
        shifts,
        today,
      })}
    </OrganisationPage>
  );
}

function renderBody(
  employment: Awaited<ReturnType<typeof loadMyEmployment>>,
  signatureLoad: Awaited<ReturnType<typeof loadMySignature>>,
  orgSlug: string,
  duty: { shifts: MyShifts | null; today: string }
) {
  if (!employment.ok) {
    if (employment.reason === "not-granted") {
      return (
        <p className="text-muted-foreground">
          You cannot file an absentee report in this organisation.
        </p>
      );
    }
    if (employment.reason === "not-employed") {
      return (
        <p className="text-muted-foreground">
          You have no current employment record in this organisation, so you
          cannot file an absentee report here.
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
  if (!employment.employment.department_id) {
    return (
      <p className="text-muted-foreground">
        Your employment record has no department yet, so you cannot file an
        absentee report. Ask HR to add one.
      </p>
    );
  }
  return (
    <AbsenteeReportForm
      departmentName={employment.employment.department_name}
      orgSlug={orgSlug}
      requestId={crypto.randomUUID()}
      shifts={duty.shifts}
      signature={signatureChoice(signatureLoad)}
      signatureHref={portalHref(env.GAA_ADMIN_APP_URL, SIGNATURE_PORTAL_PATH)}
      today={duty.today}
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
