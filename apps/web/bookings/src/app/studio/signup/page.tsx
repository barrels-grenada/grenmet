import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { BookingStarterTemplate } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import Link from "next/link";
import { BarrelsSetsYouUp } from "@/components/studio/barrels-sets-you-up";
import { StartBusinessForm } from "@/components/studio/start-business-form";
import { StudioPlainFrame } from "@/components/studio/studio-shell";
import { CARD_LINK } from "@/components/studio/studio-ui";
import { env } from "@/env";
import { getSignupStatus } from "@/lib/business-signup";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { listBusinessTemplates } from "@/lib/studio-api";

export const metadata: Metadata = {
  title: "Start your business",
};

const RETURN_TO = "/studio/signup";

/**
 * Start your business (ADR-0066, #2048). Open only while self sign-up is
 * switched on; otherwise the page says Barrels sets businesses up. The starter
 * templates are suggestions: if they cannot be read the form still works, with
 * "Start with no services" as the only choice.
 */
export default async function StartBusinessPage() {
  const session = await requireSession(RETURN_TO);
  const status = await getSignupStatus();

  if (!status.enabled) {
    return (
      <StudioPlainFrame user={session}>
        <div className="space-y-6">
          <PageHeader title="Start your business" />
          <BarrelsSetsYouUp />
          <Link className={CARD_LINK} href="/studio">
            Back to your businesses
          </Link>
        </div>
      </StudioPlainFrame>
    );
  }

  let templates: BookingStarterTemplate[] = [];
  try {
    templates = await listBusinessTemplates(session.accessToken);
  } catch (error) {
    reportError(error, "bookings-signup-templates");
  }

  return (
    <StudioPlainFrame user={session}>
      <div className="space-y-6">
        <PageHeader
          description={`Free for ${status.trialDays} days. Nothing is public until you open your booking page.`}
          title="Start your business"
        />
        <StartBusinessForm
          ownerName={session.fullName}
          templates={templates}
          trialDays={status.trialDays}
          turnstileSiteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
        />
      </div>
    </StudioPlainFrame>
  );
}
