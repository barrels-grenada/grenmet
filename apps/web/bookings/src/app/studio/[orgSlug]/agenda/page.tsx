import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type {
  BookingAgendaItem,
  BookingExceptionPublic,
  BookingProviderPublic,
} from "@barrelsgd/api-client";
import {
  formatDay,
  formatPrice,
  formatTime,
} from "@barrelsgd/bookings-web/lib/booking-format";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AgendaBlock } from "@/components/studio/agenda/agenda-block";
import { BlockTimeButton } from "@/components/studio/agenda/block-time";
import { ReferenceSearch } from "@/components/studio/agenda/reference-search";
import {
  DepositBadge,
  ExpiresSoonBadge,
  StatusBadge,
} from "@/components/studio/badges";
import { BookingAddress } from "@/components/studio/booking-address";
import { NeedsConfirming } from "@/components/studio/needs-confirming";
import { ReturningClientTag } from "@/components/studio/returning-client";
import { SetupChecklist } from "@/components/studio/setup-checklist";
import { StudioAlert } from "@/components/studio/studio-alert";
import { CARD, CARD_LINK, FOCUS } from "@/components/studio/studio-ui";
import { env } from "@/env";
import type { BlockBooking, BlockBounds } from "@/lib/agenda-blocks";
import { blockBounds, blocksByDay, mergeDayEntries } from "@/lib/agenda-blocks";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import type { SetupStep } from "@/lib/setup-checklist";
import { setupSteps } from "@/lib/setup-checklist";
import {
  getAgenda,
  getProfile,
  getSettings,
  listExceptions,
  listProviders,
  searchBookingsByReference,
} from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import { guarded, loadOrganisation } from "@/lib/studio-page";
import { loadBusinessProfile, loadPendingRequests } from "@/lib/studio-pending";
import type { AgendaRange } from "@/lib/studio-view";
import {
  agendaChips,
  bookingHref,
  canManageBookings,
  DEFAULT_TIMEZONE,
  daysIn,
  isUuid,
  parseRange,
  rangeLabel,
  stepDay,
  todayIn,
} from "@/lib/studio-view";

/** The longest reference the API accepts (the search route's limit). */
const REFERENCE_MAX = 20;

/**
 * Opens the booking a typed reference names (the one match), else says no booking
 * has it. A reference longer than the API takes cannot match, so it is not sent.
 */
async function lookupReference(
  accessToken: string,
  organisationId: string,
  base: string,
  orgSlug: string,
  reference: string | undefined
): Promise<
  { ok: true; missing: string | null } | { ok: false; failure: StudioFailure }
> {
  if (!reference) {
    return { ok: true, missing: null };
  }
  if (reference.length > REFERENCE_MAX) {
    return { ok: true, missing: reference };
  }
  const found = await guarded(
    () => searchBookingsByReference(accessToken, organisationId, reference),
    base
  );
  if (!found.ok) {
    return found;
  }
  const [match] = found.value;
  if (match) {
    redirect(bookingHref(orgSlug, match));
  }
  return { ok: true, missing: reference };
}

export const metadata: Metadata = {
  title: "Agenda",
};

interface AgendaPageProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  const item = Array.isArray(value) ? value[0] : value;
  return item?.trim() || undefined;
}

interface Href {
  pathname: string;
  query: Record<string, string>;
}

const CONTROL =
  "inline-flex min-h-11 items-center justify-center rounded-full border border-border px-4 font-medium transition-colors duration-[120ms]";

function pill(active: boolean): string {
  return cn(
    CONTROL,
    FOCUS,
    active
      ? "border-primary bg-primary text-primary-foreground"
      : "bg-background text-foreground hover:bg-muted active:bg-muted"
  );
}

/** The day and week controls share one row on a phone: narrower padding, still 44 px tall. */
function compactPill(active: boolean): string {
  return cn(
    "border-border inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-4 text-sm font-medium transition-colors duration-[120ms]",
    FOCUS,
    active
      ? "border-primary bg-primary text-primary-foreground"
      : "bg-background text-foreground hover:bg-muted active:bg-muted"
  );
}

/** The page offset from the query: a positive whole number, else the first page. */
function parseOffset(value: string | undefined): number {
  const offset = Number(value);
  return Number.isInteger(offset) && offset > 0 ? offset : 0;
}

/** Builds agenda links that keep the view, day and provider unless overridden. */
function agendaLink(
  base: string,
  range: { day: string; view: string },
  providerId: string | undefined
) {
  return (overrides: {
    date?: string;
    offset?: number;
    provider?: string | null;
    view?: string;
  }) => {
    const next: Record<string, string> = {
      view: overrides.view ?? range.view,
      date: overrides.date ?? range.day,
    };
    const provider =
      overrides.provider === undefined ? providerId : overrides.provider;
    if (provider) {
      next.provider = provider;
    }
    if (overrides.offset) {
      next.offset = String(overrides.offset);
    }
    return { pathname: base, query: next };
  };
}

function agendaBookings(
  agenda: Awaited<
    ReturnType<typeof guarded<Awaited<ReturnType<typeof getAgenda>>>>
  >
): BlockBooking[] {
  if (!agenda.ok) return [];
  return agenda.value.days.flatMap((entry) =>
    entry.bookings.map(toBlockBooking)
  );
}

export default async function AgendaPage({
  params,
  searchParams,
}: AgendaPageProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const base = `/studio/${orgSlug}/agenda`;
  const session = await requireSession(base);

  const providerParam = first(query.provider);
  const providerId = isUuid(providerParam) ? providerParam : undefined;
  const offset = parseOffset(first(query.offset));

  const org = await loadOrganisation(session, orgSlug, base);
  if (!org.ok) {
    return <StudioAlert backHref="/studio" failure={org.failure} />;
  }
  const organisationId = org.value.id;

  // A typed reference opens its booking; a miss is said on the search box.
  const lookup = await lookupReference(
    session.accessToken,
    organisationId,
    base,
    orgSlug,
    first(query.reference)
  );
  if (!lookup.ok) {
    return <StudioAlert backHref="/studio" failure={lookup.failure} />;
  }

  // "Today" is the day on the business's own calendar, so its zone comes first.
  // The same profile read gives the public booking address for the header.
  const profile = await guarded(
    () => loadBusinessProfile(session.accessToken, organisationId),
    base
  );
  if (!profile.ok) {
    return <StudioAlert backHref="/studio" failure={profile.failure} />;
  }
  const publicSlug = profile.value.publicSlug;
  const today = todayIn(profile.value.timezone);
  const range = parseRange(
    { view: first(query.view), date: first(query.date) },
    today
  );

  const [agenda, providers, setupSteps, pending, stored] = await Promise.all([
    guarded(
      () =>
        getAgenda(session.accessToken, organisationId, {
          fromDate: range.from,
          toDate: range.to,
          providerId,
          ...(offset > 0 ? { offset } : {}),
        }),
      base
    ),
    // The filter is a convenience: without providers the agenda still works.
    listProviders(session.accessToken, organisationId).catch((error) => {
      reportError(error, "studio");
      return [];
    }),
    setupChecklistSteps(
      session.accessToken,
      organisationId,
      canManageBookings(org.value.role),
      base
    ),
    guarded(
      () =>
        loadPendingRequests(
          session.accessToken,
          organisationId,
          profile.value.timezone
        ),
      base
    ),
    // Only the expiry wording needs the stored profile; without it no line shows.
    guarded(() => getProfile(session.accessToken, organisationId), base),
  ]);
  const expiryHours = stored.ok
    ? stored.value?.pending_expiry_hours
    : undefined;
  const showSetup = setupSteps.some((step) => !step.done);
  // Blocked time is read per provider (there is no organisation-wide list),
  // for the days on screen, on the business clock.
  const bounds = blockBounds(range.from, range.to, profile.value.timezone);
  const blockRead = await loadBlocks(
    session.accessToken,
    organisationId,
    providers,
    providerId,
    bounds
  );

  const link = agendaLink(base, range, providerId);

  // Names come from every provider so old bookings keep theirs; only active
  // providers are offered as filters and as the person of a new block.
  const providerNames = new Map(providers.map((item) => [item.id, item.name]));
  const activeProviders = providers.filter((item) => item.active);
  const canManage = canManageBookings(org.value.role);
  const blockAction = blockActionFor({
    bookings: agendaBookings(agenda),
    canManage,
    filteredProviderId: providerId,
    orgSlug,
    providers: activeProviders,
    zone: profile.value.timezone,
  });

  return (
    <div className="space-y-6">
      {/* New booking lives in the shell's top bar (owners and admins). */}
      <PageHeader title="Agenda" />

      <ReferenceSearch action={base} missing={lookup.missing} />

      <NeedsConfirming
        expiryHours={expiryHours}
        orgSlug={orgSlug}
        pending={pending}
      />

      {showSetup ? (
        <SetupChecklist orgSlug={orgSlug} steps={setupSteps} />
      ) : null}

      {publicSlug ? (
        <BookingAddress
          orgSlug={orgSlug}
          publicSlug={publicSlug}
          siteOrigin={env.NEXT_PUBLIC_SITE_URL}
        />
      ) : (
        <p className={`${CARD} text-foreground text-sm`}>
          Your booking page has no address yet.{" "}
          <Link
            className={CARD_LINK}
            href={{ pathname: `/studio/${orgSlug}/settings` }}
          >
            Set it up in Settings
          </Link>
        </p>
      )}

      {/* One row on a phone: previous, today, next, then the day and week views. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Change date" className="flex items-center gap-1">
          <Link
            className={compactPill(false)}
            href={link({ date: stepDay(range, -1) })}
          >
            Prev
          </Link>
          <Link className={compactPill(false)} href={link({ date: today })}>
            Today
          </Link>
          <Link
            className={compactPill(false)}
            href={link({ date: stepDay(range, 1) })}
          >
            Next
          </Link>
        </nav>
        <nav aria-label="Agenda view" className="flex items-center gap-1">
          <Link
            aria-current={range.view === "day" ? "page" : undefined}
            className={compactPill(range.view === "day")}
            href={link({ view: "day" })}
          >
            Day
          </Link>
          <Link
            aria-current={range.view === "week" ? "page" : undefined}
            className={compactPill(range.view === "week")}
            href={link({ view: "week" })}
          >
            Week
          </Link>
        </nav>
      </div>

      {activeProviders.length > 1 ? (
        <nav aria-label="Filter by provider" className="flex flex-wrap gap-2">
          <Link
            aria-current={providerId ? undefined : "true"}
            className={pill(!providerId)}
            href={link({ provider: null })}
          >
            All providers
          </Link>
          {activeProviders.map((provider) => (
            <Link
              aria-current={providerId === provider.id ? "true" : undefined}
              className={pill(providerId === provider.id)}
              href={link({ provider: provider.id })}
              key={provider.id}
            >
              {provider.name}
            </Link>
          ))}
        </nav>
      ) : null}

      <h2 className="text-foreground text-lg font-semibold">
        {rangeLabel(range)}
      </h2>

      {agenda.ok ? (
        <AgendaDays
          blockAction={blockAction}
          blocks={blockRead.blocks}
          blocksFailed={blockRead.failed}
          canManage={canManage}
          days={agenda.value.days}
          nextHref={
            offset + agenda.value.limit < agenda.value.total
              ? link({ offset: offset + agenda.value.limit })
              : null
          }
          orgSlug={orgSlug}
          previousHref={
            offset > 0
              ? link({ offset: Math.max(0, offset - agenda.value.limit) })
              : null
          }
          providerNames={providerNames}
          publicSlug={publicSlug}
          range={range}
          timezone={agenda.value.timezone || DEFAULT_TIMEZONE}
          today={today}
          total={agenda.value.total}
        />
      ) : (
        <StudioAlert
          backHref={base}
          backLabel="Reload the agenda"
          failure={agenda.failure}
        />
      )}
    </div>
  );
}

/**
 * The checklist's steps for an owner or admin. A member gets none, and a failed
 * settings read gives none (the agenda still shows); `guarded` reports the fault.
 */
async function setupChecklistSteps(
  accessToken: string,
  organisationId: string,
  manages: boolean,
  base: string
): Promise<SetupStep[]> {
  if (!manages) {
    return [];
  }
  const settings = await guarded(
    () => getSettings(accessToken, organisationId),
    base
  );
  return settings.ok ? setupSteps(settings.value) : [];
}

/**
 * What the agenda's "Block this time" needs: managers only, and at least one
 * active person to block. The filtered person is the default when one is set.
 */
function blockActionFor({
  bookings,
  canManage,
  filteredProviderId,
  orgSlug,
  providers,
  zone,
}: {
  bookings: BlockBooking[];
  canManage: boolean;
  filteredProviderId: string | undefined;
  orgSlug: string;
  providers: BookingProviderPublic[];
  zone: string;
}): BlockAction | null {
  const defaultProviderId = filteredProviderId ?? providers[0]?.id;
  if (!(canManage && defaultProviderId)) {
    return null;
  }
  return {
    bookings,
    defaultProviderId,
    orgSlug,
    providers: providers.map((item) => ({ id: item.id, name: item.name })),
    zone,
  };
}

/** The booking fields the block dialog may show: no contact details reach the client. */
function toBlockBooking(booking: BookingAgendaItem): BlockBooking {
  return {
    customer_name: booking.customer_name,
    ends_at: booking.ends_at,
    id: booking.id,
    provider_id: booking.provider_id,
    service_name: booking.service_name,
    starts_at: booking.starts_at,
    status: booking.status,
  };
}

/**
 * The blocked time for the days on screen: one read per active provider
 * (filtered to the chosen provider). A retired person's old blocks are not
 * read: the API has no organisation-wide exceptions list, and a retired person
 * takes no new blocks. A failed read gives no blocks and says so; the bookings
 * still show. `reportError` records the fault.
 */
async function loadBlocks(
  accessToken: string,
  organisationId: string,
  providers: { active: boolean; id: string }[],
  providerId: string | undefined,
  bounds: BlockBounds
): Promise<{ blocks: BookingExceptionPublic[]; failed: boolean }> {
  const targets = providers.filter(
    (item) =>
      item.active && (providerId === undefined || item.id === providerId)
  );
  const reads = await Promise.all(
    targets.map((item) =>
      listExceptions(
        accessToken,
        organisationId,
        item.id,
        bounds.startsFrom,
        bounds.endsBefore
      ).catch((error: unknown) => {
        reportError(error, "studio");
        return null;
      })
    )
  );
  return {
    blocks: reads.flatMap((read) => read ?? []),
    failed: reads.some((read) => read === null),
  };
}

interface BlockAction {
  bookings: BlockBooking[];
  defaultProviderId: string;
  orgSlug: string;
  providers: { id: string; name: string }[];
  zone: string;
}

function AgendaDays({
  blockAction,
  blocks,
  blocksFailed,
  canManage,
  days,
  nextHref,
  orgSlug,
  previousHref,
  publicSlug,
  total: allMatching,
  providerNames,
  range,
  timezone,
  today,
}: {
  blockAction: BlockAction | null;
  blocks: BookingExceptionPublic[];
  blocksFailed: boolean;
  canManage: boolean;
  days: { bookings: BookingAgendaItem[]; day: string }[];
  nextHref: Href | null;
  orgSlug: string;
  previousHref: Href | null;
  publicSlug: string | null;
  total: number;
  providerNames: Map<string, string>;
  range: AgendaRange;
  timezone: string;
  today: string;
}) {
  const byDay = new Map(days.map((entry) => [entry.day, entry.bookings]));
  const total = days.reduce((sum, entry) => sum + entry.bookings.length, 0);
  const shown = range.view === "week" ? daysIn(range) : [range.day];
  const blocksOn = blocksByDay(blocks, shown, timezone);
  const blockCount = [...blocksOn.values()].reduce(
    (sum, list) => sum + list.length,
    0
  );
  const nothingBooked = total === 0 && blockCount === 0;

  // The "Block this time" action on the day view sits above everything, so an
  // empty day can still be blocked.
  const dayAction =
    range.view === "day" && blockAction ? (
      <BlockTimeButton
        bookings={blockAction.bookings}
        day={range.day}
        defaultProviderId={blockAction.defaultProviderId}
        orgSlug={blockAction.orgSlug}
        providers={blockAction.providers}
        zone={blockAction.zone}
      />
    ) : null;

  // The next step for an empty agenda is the business's own page (what
  // customers see) or, until a profile exists, the Settings that create it.
  const emptyLink = publicSlug
    ? { href: { pathname: `/${publicSlug}` }, label: "Open your booking page" }
    : {
        href: { pathname: `/studio/${orgSlug}/settings` },
        label: "Set up your booking page",
      };

  const emptyNote = nothingBooked ? (
    <section className={`${CARD} space-y-2`}>
      <h3 className="text-foreground text-lg font-semibold">
        {range.view === "day"
          ? `No bookings on ${formatDay(range.day, true)}`
          : "No bookings this week"}
      </h3>
      <p className="text-foreground/80">
        Bookings made on your booking page appear here as they come in. Try
        another {range.view === "day" ? "day" : "week"}, or choose All providers
        if a filter is on.
      </p>
      <Link className={CARD_LINK} href={emptyLink.href}>
        {emptyLink.label}
      </Link>
    </section>
  ) : null;

  if (nothingBooked && range.view === "day") {
    return (
      <div className="space-y-6">
        {dayAction}
        {emptyNote}
      </div>
    );
  }

  const paging =
    allMatching > total || previousHref ? (
      <p
        className={`${CARD} text-foreground flex flex-wrap items-center gap-3`}
        role="status"
      >
        <span>{`Showing ${total} of ${allMatching} bookings`}</span>
        {previousHref ? (
          <Link className={pill(false)} href={previousHref}>
            Previous bookings
          </Link>
        ) : null}
        {nextHref ? (
          <Link className={pill(false)} href={nextHref}>
            More bookings
          </Link>
        ) : null}
      </p>
    ) : null;

  return (
    <div className="space-y-6">
      {dayAction}
      {blocksFailed ? (
        <p className={`${CARD} text-destructive font-medium`} role="alert">
          Blocked times could not be loaded. Bookings are still shown; try again
          later.
        </p>
      ) : null}
      {emptyNote}
      {paging}
      {shown.map((day) => {
        const entries = mergeDayEntries(
          byDay.get(day) ?? [],
          blocksOn.get(day) ?? []
        );
        return (
          <section aria-labelledby={`day-${day}`} key={day}>
            {range.view === "week" ? (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-foreground font-semibold" id={`day-${day}`}>
                  {formatDay(day, true)}
                  {day === today ? " (today)" : ""}
                </h3>
                {blockAction ? (
                  <BlockTimeButton
                    bookings={blockAction.bookings}
                    day={day}
                    defaultProviderId={blockAction.defaultProviderId}
                    orgSlug={blockAction.orgSlug}
                    providers={blockAction.providers}
                    zone={blockAction.zone}
                  />
                ) : null}
              </div>
            ) : null}
            {entries.length === 0 ? (
              <p className={`${CARD} text-foreground/80`}>No bookings.</p>
            ) : (
              <ul className={cn(CARD, "divide-border divide-y p-2 sm:p-3")}>
                {entries.map((entry) =>
                  entry.kind === "booking" ? (
                    <li key={`booking-${entry.item.id}`}>
                      <BookingRow
                        booking={entry.item}
                        orgSlug={orgSlug}
                        providerName={providerNames.get(entry.item.provider_id)}
                        timezone={timezone}
                      />
                    </li>
                  ) : (
                    <li key={`block-${entry.item.id}`}>
                      <AgendaBlock
                        block={entry.item}
                        canManage={canManage}
                        day={day}
                        orgSlug={orgSlug}
                        providerName={providerNames.get(entry.item.provider_id)}
                        timezone={timezone}
                      />
                    </li>
                  )
                )}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function BookingRow({
  booking,
  orgSlug,
  providerName,
  timezone,
}: {
  booking: BookingAgendaItem;
  orgSlug: string;
  providerName: string | undefined;
  timezone: string;
}) {
  return (
    <Link
      className={`${FOCUS} hover:bg-muted active:bg-muted grid min-h-14 gap-2 rounded-2xl p-3 transition-colors duration-[120ms] md:grid-cols-[13rem_1fr_auto] md:items-center`}
      href={{ pathname: bookingHref(orgSlug, booking) }}
    >
      <span className="text-foreground font-semibold">
        {formatTime(booking.starts_at, timezone)} to{" "}
        {formatTime(booking.ends_at, timezone)}
      </span>
      <span className="min-w-0">
        <span className="text-foreground block font-medium break-words">
          {booking.customer_name}
        </span>
        <span className="text-foreground/80 block text-sm">
          {booking.service_name}
          {providerName ? ` with ${providerName}` : ""}
          {`, ${formatPrice(booking.price_minor, booking.currency, booking.price_varies)}`}
        </span>
      </span>
      <span className="flex flex-wrap gap-2">
        <StatusBadge kind={booking.payment_kind} status={booking.status} />
        {booking.returning_client && booking.status === "pending" ? (
          <ReturningClientTag />
        ) : null}
        {agendaChips(booking).map((chip) =>
          chip.kind === "expires_soon" ? (
            <ExpiresSoonBadge key="expires-soon" />
          ) : (
            <DepositBadge key="deposit" view={chip.view} />
          )
        )}
      </span>
    </Link>
  );
}
