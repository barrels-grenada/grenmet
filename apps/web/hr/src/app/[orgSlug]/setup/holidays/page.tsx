import type { Metadata, Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { HolidayForm } from "@/components/holiday-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  BackLink,
  SetupLoadProblem,
  SharedCatalogueNote,
} from "@/components/setup-screen";
import { loadHolidays } from "@/lib/hr-setup-holidays";
import { parseYearParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Holidays" };

export const dynamic = "force-dynamic";

interface HolidaysProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ removed?: string; year?: string }>;
}

function pickYear(raw: string | undefined): number {
  return parseYearParam(raw) ?? new Date().getFullYear();
}

/**
 * Public holidays at `/<orgSlug>/setup/holidays?year=`: the year's list and a
 * form to add one. The calendar is the country's, shared by every
 * organisation; the API decides who may read and change it.
 */
export default async function SetupHolidaysPage({
  params,
  searchParams,
}: HolidaysProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const year = pickYear(query.year);
  const gate = await openMyScreen(orgSlug, "setup/holidays");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadHolidays(accessToken, year);
  const base = `/${organisation.slug}/setup/holidays`;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Holidays"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
      </MyScreenHeader>
      <nav aria-label="Year" className="flex flex-wrap gap-4">
        <BackLink href={`${base}?year=${year - 1}`}>{year - 1}</BackLink>
        <span className="inline-flex min-h-11 items-center font-semibold">
          {year}
        </span>
        <BackLink href={`${base}?year=${year + 1}`}>{year + 1}</BackLink>
      </nav>
      {query.removed === "1" ? (
        <DoneMessage>Holiday removed.</DoneMessage>
      ) : null}
      {load.ok ? (
        <>
          <SharedCatalogueNote
            noun="Holidays"
            permission="roster.holidays.manage"
          />
          <HolidayForm orgSlug={organisation.slug} />
          {load.holidays.length === 0 ? (
            <p className="text-muted-foreground">No holidays set for {year}.</p>
          ) : (
            <ul>
              {load.holidays.map((holiday) => (
                <li key={holiday.id}>
                  <Link
                    className="inline-flex min-h-11 items-center underline underline-offset-4"
                    href={`${base}/${holiday.id}?year=${year}` as Route}
                  >
                    {holiday.holiday_date} {holiday.name}
                    {holiday.needs_verification ? " (to be confirmed)" : ""}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <SetupLoadProblem noun="Holidays" reason={load.reason} shared />
      )}
    </OrganisationPage>
  );
}
