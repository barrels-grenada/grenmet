import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { ShiftForm } from "@/components/shift-form";
import { loadShiftTypes } from "@/lib/hr-setup-shifts";

export const metadata: Metadata = { title: "Edit shift type" };

export const dynamic = "force-dynamic";

interface ShiftProps {
  params: Promise<{ code: string; orgSlug: string }>;
}

/** One shift type, found in the catalogue list (there is no per-shift read). */
export default async function SetupShiftPage({ params }: ShiftProps) {
  const { code, orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/shifts");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadShiftTypes(accessToken);
  const shift = load.ok
    ? load.shifts.find((item) => item.code === decodeURIComponent(code))
    : undefined;

  let body = (
    <p className="text-muted-foreground">This shift type could not be found.</p>
  );
  if (!load.ok) {
    body = <SetupLoadProblem noun="Shift types" reason={load.reason} />;
  } else if (shift) {
    body = <ShiftForm orgSlug={organisation.slug} shift={shift} />;
  }

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Edit shift type"
      >
        <BackLink href={`/${organisation.slug}/setup/shifts`}>
          Back to shift types
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
