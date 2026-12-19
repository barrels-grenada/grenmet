import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { BookingWaitlistEntry } from "@barrelsgd/api-client";
import { formatDay } from "@barrelsgd/bookings-web/lib/booking-format";
import type { Metadata } from "next";
import Link from "next/link";
import { INPUT } from "@/components/studio/settings/settings-ui";
import { StudioAlert } from "@/components/studio/studio-alert";
import {
  CARD,
  PRIMARY_ACTION,
  SECONDARY_ACTION,
} from "@/components/studio/studio-ui";
import { requireSession } from "@/lib/session";
import type { WaitlistPage as WaitlistData } from "@/lib/studio-api";
import {
  getBusinessTimezone,
  listProviders,
  listServices,
  listWaitlist,
} from "@/lib/studio-api";
import { guarded, loadOrganisation } from "@/lib/studio-page";
import { canManageBookings, isDay, isUuid, todayIn } from "@/lib/studio-view";
import { EntriesSection } from "./entries-section";

export const metadata: Metadata = {
  title: "Waitlist",
};

interface WaitlistPageProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | undefined {
  const item = Array.isArray(value) ? value[0] : value;
  return item?.trim() || undefined;
}

type WaitlistRead = Awaited<ReturnType<typeof guarded<WaitlistData>>> | null;

/** The entries and flags of a waitlist read, or the empty defaults when it failed. */
function readWaitlist(list: WaitlistRead) {
  if (list?.ok !== true) {
    return {
      enabled: null,
      entries: [] as BookingWaitlistEntry[],
      truncated: false,
    };
  }
  return list.value;
}

function listFailure(list: WaitlistRead): string | null {
  if (!list || list.ok) return null;
  return `${list.failure.message} ${list.failure.nextStep}`;
}

function WaitlistStatus({
  editable,
  enabled,
  orgSlug,
}: {
  editable: boolean;
  enabled: boolean | null;
  orgSlug: string;
}) {
  return (
    <div className={`${CARD} space-y-4`}>
      <p className="font-medium">
        {enabled === null && "The waitlist status could not be read yet."}
        {enabled === true && "The waitlist is on."}
        {enabled === false &&
          "The waitlist is off, so nobody can join it right now."}
      </p>
      {editable ? (
        <p className="text-muted-foreground text-sm">
          <Link
            className="underline"
            href={`/studio/${orgSlug}/settings#waitlist`}
          >
            Waitlist settings
          </Link>{" "}
          turn it on or off.
        </p>
      ) : null}
    </div>
  );
}

function NoServices({ orgSlug }: { orgSlug: string }) {
  return (
    <div className={`${CARD} space-y-3`}>
      <p className="font-semibold">No services yet</p>
      <p className="text-muted-foreground">
        The waitlist is kept per service and day. Add a service first.
      </p>
      <Link className={PRIMARY_ACTION} href={`/studio/${orgSlug}/services`}>
        Go to services
      </Link>
    </div>
  );
}

function FilterForm({
  day,
  here,
  selectedId,
  services,
}: {
  day: string;
  here: string;
  selectedId: string | undefined;
  services: { id: string; name: string }[];
}) {
  return (
    <form
      action={here}
      className={`${CARD} grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end`}
      method="get"
    >
      <div className="space-y-1">
        <label className="font-medium" htmlFor="waitlist-service">
          Service
        </label>
        <select
          className={INPUT}
          defaultValue={selectedId}
          id="waitlist-service"
          name="service"
        >
          {services.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <label className="font-medium" htmlFor="waitlist-date">
          Day
        </label>
        <input
          className={INPUT}
          defaultValue={day}
          id="waitlist-date"
          name="date"
          type="date"
        />
      </div>
      <button className={SECONDARY_ACTION} type="submit">
        Show
      </button>
    </form>
  );
}

/** People who asked for a fully booked day, in the order they joined. */
export default async function WaitlistPage({
  params,
  searchParams,
}: WaitlistPageProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const here = `/studio/${orgSlug}/waitlist`;
  const session = await requireSession(here);

  const org = await loadOrganisation(session, orgSlug, here);
  if (!org.ok) {
    return <StudioAlert backHref="/studio" failure={org.failure} />;
  }
  const organisationId = org.value.id;
  const editable = canManageBookings(org.value.role);

  const [services, zone] = await Promise.all([
    guarded(() => listServices(session.accessToken, organisationId), here),
    guarded(
      () => getBusinessTimezone(session.accessToken, organisationId),
      here
    ),
  ]);
  if (!services.ok) {
    return <StudioAlert backHref="/studio" failure={services.failure} />;
  }
  if (!zone.ok) {
    return <StudioAlert backHref="/studio" failure={zone.failure} />;
  }

  const requestedService = first(query.service);
  const service =
    services.value.find((item) => item.id === requestedService) ??
    services.value[0] ??
    null;
  const requestedDate = first(query.date);
  const day = isDay(requestedDate) ? requestedDate : todayIn(zone.value);

  const [list, providers] = await Promise.all([
    service && isUuid(service.id)
      ? guarded(
          () =>
            listWaitlist(session.accessToken, organisationId, {
              serviceId: service.id,
              wantedOn: day,
            }),
          here
        )
      : Promise.resolve(null),
    guarded(() => listProviders(session.accessToken, organisationId), here),
  ]);
  const providerNames = new Map(
    providers.ok ? providers.value.map((p) => [p.id, p.name]) : []
  );
  const { entries, enabled, truncated } = readWaitlist(list);

  return (
    <div className="space-y-6">
      <PageHeader
        description="People who asked for a day that was fully booked. Nothing is held for anyone: the first to book gets a time."
        title="Waitlist"
      />

      <WaitlistStatus editable={editable} enabled={enabled} orgSlug={orgSlug} />

      {services.value.length === 0 ? (
        <NoServices orgSlug={orgSlug} />
      ) : (
        <>
          <FilterForm
            day={day}
            here={here}
            selectedId={service?.id}
            services={services.value}
          />

          <EntriesSection
            editable={editable}
            enabled={enabled}
            entries={entries}
            failure={listFailure(list)}
            orgSlug={orgSlug}
            providerNames={providerNames}
            timeZone={zone.value}
            title={`${service ? service.name : "Service"} on ${formatDay(day, true)}`}
            truncated={truncated}
          />
        </>
      )}
    </div>
  );
}
