import type { PublicHolidayPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { HolidayForm, RemoveHolidayForm } from "@/components/holiday-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  BackLink,
  SetupLoadProblem,
  SharedCatalogueNote,
} from "@/components/setup-screen";
import { loadHolidays } from "@/lib/hr-setup-holidays";
import { parseYearParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Edit holiday" };

export const dynamic = "force-dynamic";

interface HolidayProps {
  params: Promise<{ holidayId: string; orgSlug: string }>;
  searchParams: Promise<{ year?: string }>;
}

/**
 * One holiday. There is no per-holiday read, so it is found in the lists of
 * the year in `?year=` (the list page links here without it: the year is then
 * searched from the holiday's own list around today).
 */
export default async function SetupHolidayPage({
  params,
  searchParams,
}: HolidayProps) {
  const { holidayId, orgSlug } = await params;
  const requested = parseYearParam((await searchParams).year);
  const gate = await openMyScreen(orgSlug, "setup/holidays");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const now = new Date().getFullYear();
  const years = requested ? [requested] : [now, now + 1, now - 1];
  let problem: "not-admin" | "unavailable" | undefined;
  let holiday: PublicHolidayPublic | undefined;
  for (const year of years) {
    const load = await loadHolidays(accessToken, year);
    if (!load.ok) {
      problem = load.reason;
      break;
    }
    holiday = load.holidays.find((item) => item.id === holidayId);
    if (holiday) {
      break;
    }
  }

  let body = (
    <p className="text-muted-foreground">This holiday could not be found.</p>
  );
  if (problem) {
    body = <SetupLoadProblem noun="Holidays" reason={problem} shared />;
  } else if (holiday) {
    body = (
      <>
        <SharedCatalogueNote
          noun="Holidays"
          permission="roster.holidays.manage"
        />
        <HolidayForm holiday={holiday} orgSlug={organisation.slug} />
        <RemoveHolidayForm holiday={holiday} orgSlug={organisation.slug} />
      </>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Edit holiday"
      >
        <BackLink href={`/${organisation.slug}/setup/holidays`}>
          Back to holidays
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
