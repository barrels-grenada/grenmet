import { randomUUID } from "node:crypto";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { ClockForm } from "@/components/clock-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = {
  title: "Clock in",
};

export const dynamic = "force-dynamic";

interface ClockProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ site?: string }>;
}

/**
 * Clock in or out at `/<orgSlug>/me/clock` (#3793). The QR link or NFC tag
 * opens it with `?site=<code>`. The slug is checked first. The punch is posted
 * by a Server Action (`POST /hr/attendance/clock`) and is pending until a
 * supervisor approves it. Works with scripts off.
 */
export default async function ClockPage({ params, searchParams }: ClockProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "me/clock");
  if (!gate.ready) {
    return gate.page;
  }
  const { organisation, organisations } = gate;
  const site = typeof query.site === "string" ? query.site.slice(0, 200) : "";
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Clock in"
      >
        <p className="text-muted-foreground text-sm">
          Scan the clock point at your workplace to record your arrival or
          departure for today&apos;s rostered shift.
        </p>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${organisation.slug}/me/timesheets` as Route}
        >
          My timesheets
        </Link>
      </MyScreenHeader>
      <ClockForm
        idempotencyKey={`clock-${randomUUID()}`}
        initialCode={site}
        orgSlug={organisation.slug}
      />
    </OrganisationPage>
  );
}
