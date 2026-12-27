import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BalanceForm, ServiceForm } from "@/components/baseline-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadOrganisationStaff } from "@/lib/hr-staff";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Staff baseline" };

export const dynamic = "force-dynamic";

interface PersonProps {
  params: Promise<{ orgSlug: string; userId: string }>;
}

/** One person's baseline, found in this organisation's own staff list (no per-person route). */
export default async function SetupBaselinePersonPage({ params }: PersonProps) {
  const { orgSlug, userId: rawId } = await params;
  const userId = decodeParam(rawId);
  if (userId === null) {
    notFound();
  }
  const gate = await openMyScreen(orgSlug, "setup/baseline");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadOrganisationStaff(accessToken, organisation.id);
  const person = load.ok
    ? load.staff.find((item) => item.user_id === userId)
    : undefined;

  let body = (
    <p className="text-muted-foreground">
      This person is not in this organisation.
    </p>
  );
  if (!load.ok) {
    body = <SetupLoadProblem noun="Staff" reason={load.reason} />;
  } else if (person) {
    body = (
      <>
        <h2 className="text-lg font-semibold">Service details</h2>
        <ServiceForm orgSlug={organisation.slug} person={person} />
        <h2 className="text-lg font-semibold">Leave balance</h2>
        <BalanceForm orgSlug={organisation.slug} person={person} />
      </>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={person?.name ?? "Staff baseline"}
      >
        <BackLink href={`/${organisation.slug}/setup/baseline`}>
          Back to staff baseline
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
