import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  BackLink,
  SetupLoadProblem,
  SharedCatalogueNote,
} from "@/components/setup-screen";
import { ShiftForm } from "@/components/shift-form";
import { loadShiftTypes } from "@/lib/hr-setup-shifts";

export const metadata: Metadata = { title: "Shift types" };

export const dynamic = "force-dynamic";

interface ShiftsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Shift types at `/<orgSlug>/setup/shifts`: the shared catalogue rosters pick
 * from, retired ones included, and a form to add one. The API decides who may
 * read it (`roster.manage` or `roster.shift_types.manage`) and change it (the
 * second, held without a scope).
 */
export default async function SetupShiftsPage({ params }: ShiftsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/shifts");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadShiftTypes(accessToken);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Shift types"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
      </MyScreenHeader>
      {load.ok ? (
        <>
          <SharedCatalogueNote
            noun="Shift types"
            permission="roster.shift_types.manage"
          />
          <ShiftForm orgSlug={organisation.slug} />
          {load.shifts.length === 0 ? (
            <p className="text-muted-foreground">No shift types yet.</p>
          ) : (
            <ul>
              {load.shifts.map((shift) => (
                <li key={shift.code}>
                  <Link
                    className="inline-flex min-h-11 items-center underline underline-offset-4"
                    href={
                      `/${organisation.slug}/setup/shifts/${encodeURIComponent(shift.code)}` as Route
                    }
                  >
                    {shift.code} {shift.label}
                    {shift.start_time && shift.end_time
                      ? ` (${shift.start_time} to ${shift.end_time})`
                      : ""}
                    {shift.is_active ? "" : " - retired"}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <SetupLoadProblem noun="Shift types" reason={load.reason} shared />
      )}
    </OrganisationPage>
  );
}
