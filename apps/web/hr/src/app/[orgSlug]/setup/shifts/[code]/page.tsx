import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  BackLink,
  SetupLoadProblem,
  SharedCatalogueNote,
} from "@/components/setup-screen";
import { ShiftForm } from "@/components/shift-form";
import { loadShiftTypes } from "@/lib/hr-setup-shifts";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Edit shift type" };

export const dynamic = "force-dynamic";

interface ShiftProps {
  params: Promise<{ code: string; orgSlug: string }>;
}

/** One shift type, found in the catalogue list (there is no per-shift read). */
export default async function SetupShiftPage({ params }: ShiftProps) {
  const { code: rawCode, orgSlug } = await params;
  const code = decodeParam(rawCode);
  if (code === null) {
    notFound();
  }
  const gate = await openMyScreen(orgSlug, "setup/shifts");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadShiftTypes(accessToken);
  const shift = load.ok
    ? load.shifts.find((item) => item.code === code)
    : undefined;

  let body = (
    <p className="text-muted-foreground">This shift type could not be found.</p>
  );
  if (!load.ok) {
    body = <SetupLoadProblem noun="Shift types" reason={load.reason} shared />;
  } else if (shift) {
    body = (
      <>
        <SharedCatalogueNote
          noun="Shift types"
          permission="roster.shift_types.manage"
        />
        <ShiftForm orgSlug={organisation.slug} shift={shift} />
      </>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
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
