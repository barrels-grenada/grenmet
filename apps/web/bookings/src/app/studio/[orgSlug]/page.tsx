import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import {
  formatDay,
  localDay,
} from "@barrelsgd/bookings-web/lib/booking-format";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { StudioAlert } from "@/components/studio/studio-alert";
import { TodayAgenda } from "@/components/studio/today/today-agenda";
import { WaitingCard } from "@/components/studio/today/waiting-card";
import { WeekNumbers } from "@/components/studio/today/week-numbers";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { getAgenda, listProviders } from "@/lib/studio-api";
import { guarded, loadOrganisation } from "@/lib/studio-page";
import { loadBusinessProfile, loadPendingRequests } from "@/lib/studio-pending";
import {
  todayEntries,
  todaySummary,
  weekNumbers,
  weekWindow,
} from "@/lib/studio-today";
import { canManageBookings, todayIn } from "@/lib/studio-view";

/** The same business slug shape the studio actions accept (lowercase letters, digits, inner hyphens). */
const ORG_SEGMENT = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/** The API's largest page; a week and the one before it fit far inside it. */
const WEEK_LIMIT = 500;

export const metadata: Metadata = {
  title: "Today",
};

/**
 * `/studio/<business>` is Today: what needs an answer, today's agenda, and
 * the week's numbers. The organisation comes from the
 * person's own list (an unknown slug is a 404), and FastAPI decides what each
 * read may return for their role. Free time is not shown: the API's slot rules
 * (closures, external calendars, buffers) are not repeated here.
 */
export default async function TodayPage({
  params,
}: Readonly<{ params: Promise<{ orgSlug: string }> }>) {
  const { orgSlug } = await params;
  if (!ORG_SEGMENT.test(orgSlug)) {
    notFound();
  }
  const base = `/studio/${orgSlug}`;
  const session = await requireSession(base);
  const org = await loadOrganisation(session, orgSlug, base);
  if (!org.ok) {
    return <StudioAlert backHref="/studio" failure={org.failure} />;
  }
  const organisationId = org.value.id;
  const canManage = canManageBookings(org.value.role);

  const profile = await guarded(
    () => loadBusinessProfile(session.accessToken, organisationId),
    base
  );
  if (!profile.ok) {
    return <StudioAlert backHref="/studio" failure={profile.failure} />;
  }
  const zone = profile.value.timezone;
  const now = new Date();
  const today = todayIn(zone, now);
  const window = weekWindow(today);

  const [week, pending, providers] = await Promise.all([
    guarded(
      () =>
        getAgenda(session.accessToken, organisationId, {
          fromDate: window.from,
          toDate: window.to,
          limit: WEEK_LIMIT,
        }),
      base
    ),
    guarded(
      () => loadPendingRequests(session.accessToken, organisationId, zone),
      base
    ),
    // Names only: without them the agenda still lists the bookings.
    listProviders(session.accessToken, organisationId).catch((error) => {
      reportError(error, "studio");
      return [];
    }),
  ]);

  const names = new Map(providers.map((item) => [item.id, item.name]));
  const all = week.ok ? week.value.days.flatMap((day) => day.bookings) : [];
  // A read cut off at its limit may leave bookings out: say so, and compare
  // no weeks.
  const truncated = week.ok && week.value.total > all.length;
  const entries = todayEntries({
    bookings: all.filter(
      (booking) => localDay(booking.starts_at, zone) === today
    ),
    providerNames: names,
  });

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <PageHeader
        description={
          week.ok
            ? `${formatDay(today, true)} · ${todaySummary(entries)}`
            : formatDay(today, true)
        }
        title="Today"
      />
      <WaitingCard canManage={canManage} orgSlug={orgSlug} pending={pending} />
      {week.ok ? (
        <>
          <TodayAgenda
            entries={entries}
            incomplete={truncated}
            orgSlug={orgSlug}
            timezone={zone}
          />
          <WeekNumbers
            numbers={weekNumbers({
              bookings: all,
              now,
              today,
              truncated,
              zone,
            })}
          />
        </>
      ) : (
        <StudioAlert
          backHref={base}
          backLabel="Reload"
          failure={week.failure}
        />
      )}
    </div>
  );
}
