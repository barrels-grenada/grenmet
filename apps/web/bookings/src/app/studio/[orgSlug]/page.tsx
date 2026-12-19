import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { BookingAgendaItem, BookingSettings } from "@barrelsgd/api-client";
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
import { blockBounds } from "@/lib/agenda-blocks";
import { loadBlocks } from "@/lib/load-blocks";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { getAgenda, getSettings, listProviders } from "@/lib/studio-api";
import { guarded, loadOrganisation } from "@/lib/studio-page";
import { loadBusinessProfile, loadPendingRequests } from "@/lib/studio-pending";
import type { FreeSlot } from "@/lib/studio-today";
import {
  freeSlots,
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
 * `/studio/<business>` is Today: what needs an answer, today's agenda with the
 * free slots, and the week's numbers. The organisation comes from the
 * person's own list (an unknown slug is a 404), and FastAPI decides what each
 * read may return for their role. Free slots need the weekly hours, which only
 * owners and admins can read, so a member sees the bookings without them.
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

  const [week, pending, providers, settings] = await Promise.all([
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
    canManage
      ? guarded(() => getSettings(session.accessToken, organisationId), base)
      : Promise.resolve(null),
  ]);

  const names = new Map(providers.map((item) => [item.id, item.name]));
  const view = week.ok
    ? await buildToday({
        accessToken: session.accessToken,
        bookings: week.value.days.flatMap((day) => day.bookings),
        names,
        now,
        organisationId,
        settings: settings?.ok ? settings.value : null,
        today,
        truncated:
          week.value.total >
          week.value.days.reduce((sum, day) => sum + day.bookings.length, 0),
        zone,
      })
    : null;

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <PageHeader
        description={
          view
            ? `${formatDay(today, true)} · ${view.summary}`
            : formatDay(today, true)
        }
        title="Today"
      />
      <WaitingCard canManage={canManage} orgSlug={orgSlug} pending={pending} />
      {view ? (
        <>
          <TodayAgenda
            entries={view.entries}
            orgSlug={orgSlug}
            timezone={zone}
          />
          <WeekNumbers numbers={view.numbers} />
        </>
      ) : null}
      {week.ok ? null : (
        <StudioAlert
          backHref={base}
          backLabel="Reload"
          failure={week.failure}
        />
      )}
    </div>
  );
}

/**
 * Today's rows and the week's numbers from the one week read. Free slots need
 * the settings read (weekly hours and services) and the blocked time, and
 * show only when both are there: a failed settings read leaves them out and
 * says nothing wrong, the bookings are still true.
 */
async function buildToday({
  accessToken,
  bookings,
  names,
  now,
  organisationId,
  settings,
  today,
  truncated,
  zone,
}: {
  accessToken: string;
  bookings: BookingAgendaItem[];
  names: Map<string, string>;
  now: Date;
  organisationId: string;
  settings: BookingSettings | null;
  today: string;
  truncated: boolean;
  zone: string;
}) {
  const todays = bookings.filter(
    (booking) => localDay(booking.starts_at, zone) === today
  );
  let slots: FreeSlot[] = [];
  let freeKnown = false;
  if (settings) {
    const read = await loadBlocks(
      accessToken,
      organisationId,
      settings.providers,
      undefined,
      blockBounds(today, today, zone)
    );
    // A failed blocks read could show a blocked hour as free: show none.
    if (!read.failed) {
      freeKnown = true;
      slots = freeSlots({
        blocks: read.blocks,
        bookings: todays,
        day: today,
        now,
        providers: settings.providers,
        services: settings.services,
        zone,
      });
    }
  }
  const entries = todayEntries({
    bookings: todays,
    providerNames: names,
    slots,
  });
  return {
    entries,
    numbers: weekNumbers({ bookings, now, today, truncated, zone }),
    summary: todaySummary(entries, freeKnown),
  };
}
