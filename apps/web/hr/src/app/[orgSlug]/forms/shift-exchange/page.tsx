import type { Metadata, Route } from "next";
import Link from "next/link";
import type { SignatureChoice } from "@/components/leave-request-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { ShiftExchangeForm } from "@/components/shift-exchange-form";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyShifts } from "@/lib/hr-my-shifts";
import { loadMySignature } from "@/lib/hr-my-signature";
import type { MyShifts } from "@/lib/my-shifts";
import { todayInGrenada } from "@/lib/roster-format";
import type { HrSession } from "@/lib/session";
import { requireSession } from "@/lib/session";

/** Where the person saves a signature until this app has its own screen. */
const SIGNATURE_PORTAL_PATH = "/profile?tab=signature";

export const metadata: Metadata = {
  title: "Shift exchange",
};

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The shift exchange form at `/<orgSlug>/forms/shift-exchange`. The slug is checked
 * first; the department shown is the person's own (`GET /hr/me/employment`) and
 * the exchange is filed for the signed-in person only, with a colleague from the same department (`GET /hr/departments/{id}/members`). They sign with their saved
 * signature (`GET /hr/signature/me`). Reading and approving reports stay in the
 * portal.
 */
export default async function ShiftExchangePage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms/shift-exchange");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [session, employment, signatureLoad, shifts] = await Promise.all([
    requireSession(`/${orgSlug}/forms/shift-exchange`),
    loadMyEmployment(accessToken, organisation.id),
    loadMySignature(accessToken),
    loadMyShifts(accessToken, todayInGrenada()),
  ]);

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Shift exchange"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${organisation.slug}/forms` as Route}
        >
          Back to HR forms
        </Link>
      </MyScreenHeader>
      {
        await renderBody(
          employment,
          signatureLoad,
          organisation.slug,
          session,
          shifts
        )
      }
    </OrganisationPage>
  );
}

async function renderBody(
  employment: Awaited<ReturnType<typeof loadMyEmployment>>,
  signatureLoad: Awaited<ReturnType<typeof loadMySignature>>,
  orgSlug: string,
  session: HrSession,
  shifts: MyShifts | null
) {
  if (!employment.ok) {
    if (employment.reason === "not-granted") {
      return (
        <p className="text-muted-foreground">
          You cannot file a shift exchange in this organisation.
        </p>
      );
    }
    if (employment.reason === "not-employed") {
      return (
        <p className="text-muted-foreground">
          You have no current employment record in this organisation, so you
          cannot file a shift exchange here.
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
        shift exchange. Ask HR to add one.
      </p>
    );
  }
  const colleagues = await loadCoApproverChoices(
    session.accessToken,
    employment.employment.department_id,
    session.userId
  );
  if (!colleagues.ok) {
    return colleagues.reason === "not-granted" ? (
      <p className="text-muted-foreground">
        You cannot see your department&apos;s colleagues, so you cannot file a
        shift exchange here.
      </p>
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load your colleagues just now. Refresh the page to try
        again.
      </p>
    );
  }
  return (
    <ShiftExchangeForm
      colleagues={colleagues.choices}
      departmentName={employment.employment.department_name}
      orgSlug={orgSlug}
      requestId={crypto.randomUUID()}
      shifts={shifts}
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
