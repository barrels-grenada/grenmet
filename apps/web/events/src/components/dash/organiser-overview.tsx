import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import { PageSection } from "@barrelsgd/admin-kit/components/page-section";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { Progress } from "@barrelsgd/ui/components/ui/progress";
import { cn } from "@barrelsgd/ui/lib/utils";
import { CalendarPlus2, CircleAlert, CircleCheck } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { formatMoney, money } from "@/domain/money";
import type {
  ManagedEvent,
  Organiser,
  OrganiserOption,
  SettlementSummary,
} from "@/domain/types";
import type { ShellEvent } from "@/lib/dash-navigation";
import { dateStamp, formatEventDate, formatTime } from "@/lib/datetime";
import { LISTING_STATUS_BADGE as STATUS_BADGE } from "@/lib/listing-status";
import type { DoorTeam, TodoItem } from "@/lib/next-event";
import {
  countdownLabel,
  nextEventOf,
  ticketsSold,
  todoBefore,
} from "@/lib/next-event";
import { DashShell } from "./dash-shell";

export interface ListingCounts {
  drafts: number;
  published: number;
  total: number;
  upcoming: number;
}

/** Counts from the organiser's own listings; drafts and cancelled are not upcoming. */
export function countListings(
  listings: readonly ManagedEvent[],
  now: Date
): ListingCounts {
  let drafts = 0;
  let published = 0;
  let upcoming = 0;
  for (const event of listings) {
    if (event.status === "draft") {
      drafts += 1;
    }
    if (event.status === "published") {
      published += 1;
      if (new Date(event.endsAt) > now) {
        upcoming += 1;
      }
    }
  }
  return { drafts, published, total: listings.length, upcoming };
}

/**
 * The overview list: events that have not ended yet, soonest first, then the
 * ended ones, most recent first. Drafts and cancelled events sort by date too.
 */
export function overviewOrder(
  listings: readonly ManagedEvent[],
  now: Date
): ManagedEvent[] {
  const nowMs = now.getTime();
  const endsMs = (event: ManagedEvent) => Date.parse(event.endsAt);
  const startsMs = (event: ManagedEvent) => Date.parse(event.startsAt);
  const upcoming = listings
    .filter((event) => endsMs(event) > nowMs)
    .sort((a, b) => startsMs(a) - startsMs(b));
  const ended = listings
    .filter((event) => endsMs(event) <= nowMs)
    .sort((a, b) => startsMs(b) - startsMs(a));
  return [...upcoming, ...ended];
}

/**
 * Totals across the ticketed events' settlement summaries (no online revenue
 * here). `active` is the valid tickets (`claimed`): issued minus refunded and
 * minus holder-cancelled. The three statuses are exclusive, so nothing is
 * subtracted twice.
 */
export function salesTotals(rows: readonly SettlementSummary[]) {
  let issued = 0;
  let active = 0;
  let refunded = 0;
  let cancelledTickets = 0;
  let admitted = 0;
  let cashMinor = 0;
  for (const row of rows) {
    issued += row.issued;
    active += row.claimed;
    refunded += row.refunded;
    cancelledTickets += row.cancelled;
    admitted += row.admitted;
    cashMinor += row.cashCollectedMinor;
  }
  return {
    active,
    admitted,
    cancelledTickets,
    cashMinor,
    issued,
    refunded,
  };
}

/** The active and issued counts are always shown. Zero adjustments are omitted. */
export function issuedBreakdown(totals: {
  active: number;
  cancelledTickets: number;
  issued: number;
  refunded: number;
}): string {
  const parts = [`${totals.active} active`, `${totals.issued} issued`];
  if (totals.refunded > 0) {
    parts.push(`${totals.refunded} refunded`);
  }
  if (totals.cancelledTickets > 0) {
    parts.push(`${totals.cancelledTickets} cancelled`);
  }
  return parts.join(" · ");
}

const RECENT_LIMIT = 5;

function CountTile({
  label,
  value,
  detail,
}: {
  label: string;
  value: number | string;
  detail?: string;
}) {
  return (
    <div className="border-border bg-card rounded-2xl border p-4">
      <p className="text-caption text-muted-foreground">{label}</p>
      <p className="text-heading-base mt-1 font-semibold tabular-nums">
        {value}
      </p>
      {detail ? (
        <p className="text-caption text-muted-foreground mt-1 tabular-nums">
          {detail}
        </p>
      ) : null}
    </div>
  );
}

function SettlementPanel({ rows }: { rows: readonly SettlementSummary[] }) {
  return (
    <section className="border-border bg-card min-w-0 rounded-2xl border p-4">
      <h2 className="text-body-base font-semibold">Settlement</h2>
      {rows.length === 0 ? (
        <p className="text-body text-muted-foreground mt-1">
          No ticketed events to settle yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="text-caption mt-2 w-full min-w-[32rem] text-left">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Event</th>
                <th className="py-1 font-medium">Active</th>
                <th className="py-1 font-medium">Issued (all)</th>
                <th className="py-1 font-medium">Admitted</th>
                <th className="py-1 font-medium">Cash</th>
                <th className="py-1 font-medium">Issues</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.listingId}>
                  <td className="py-1.5">
                    <Link
                      className="font-medium hover:underline"
                      href={`/dash/events/${row.listingId}/settlement`}
                    >
                      {row.title}
                    </Link>
                  </td>
                  <td className="py-1.5 tabular-nums">{row.claimed}</td>
                  <td className="py-1.5 tabular-nums">{row.issued}</td>
                  <td className="py-1.5 tabular-nums">{row.admitted}</td>
                  <td className="py-1.5 tabular-nums">
                    {formatMoney(money(row.cashCollectedMinor, "XCD"))}
                  </td>
                  <td className="py-1.5 tabular-nums">
                    {row.issues > 0 ? (
                      <Badge variant="light-warning">{row.issues}</Badge>
                    ) : (
                      "0"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * Sales totals from the same settlement summaries as the panel below. Only
 * what settlement reports is shown: issued tickets, admissions and cash taken
 * at the till. Online payments are not totalled here.
 */
function SalesPanel({ rows }: { rows: readonly SettlementSummary[] }) {
  const totals = salesTotals(rows);
  return (
    <section
      aria-labelledby="sales-heading"
      className="border-border bg-card min-w-0 space-y-3 rounded-2xl border p-4"
    >
      <h2 className="text-body-base font-semibold" id="sales-heading">
        Ticket sales
      </h2>
      {rows.length === 0 ? (
        <p className="text-body text-muted-foreground">
          No ticketed events yet, so there are no sales to total.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <CountTile
              detail={issuedBreakdown(totals)}
              label="Tickets active"
              value={totals.active}
            />
            <CountTile label="Admitted" value={totals.admitted} />
            <CountTile
              label="Cash at the till"
              value={formatMoney(money(totals.cashMinor, "XCD"))}
            />
          </div>
          <p className="text-caption text-muted-foreground">
            Totals for {rows.length} ticketed{" "}
            {rows.length === 1 ? "event" : "events"}, from settlement. Online
            payments are not totalled here; each event&apos;s Settlement has the
            breakdown.
          </p>
        </>
      )}
    </section>
  );
}

function TodoTag({ status }: { status: TodoItem["status"] }) {
  return status === "needed" ? (
    <Badge variant="light-warning">
      <CircleAlert aria-hidden="true" data-icon="inline-start" />
      Needed
    </Badge>
  ) : (
    <Badge variant="light-success">
      <CircleCheck aria-hidden="true" data-icon="inline-start" />
      Ready
    </Badge>
  );
}

/** One fact under the sales bar: a small label over a written value. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="text-body font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * The next event leads: a flyer-toned date block, then tickets sold against
 * capacity, the door team and the gate phones. A figure with no source (the
 * door team when the member cannot read volunteer links, tickets for a free
 * event) is left out rather than guessed.
 */
function NextEventPanel({
  door,
  event,
  now,
  row,
}: {
  door: DoorTeam | null;
  event: ManagedEvent;
  now: Date;
  row: SettlementSummary | undefined;
}) {
  const stamp = dateStamp(event.startsAt);
  const sold = ticketsSold(event, row);
  const editor = `/dash/events/${encodeURIComponent(event.id)}`;
  const to = (suffix = "") => `${editor}${suffix}` as Route;
  const ticketed = event.admission === "ticketed";
  const left = sold && sold.capacity > 0 ? sold.capacity - sold.sold : null;
  return (
    <section
      aria-labelledby="next-event-heading"
      className="bg-card grid overflow-hidden rounded-2xl border md:grid-cols-[17.5rem_1fr]"
    >
      <div className="bg-primary text-primary-foreground flex min-h-32 flex-col justify-between gap-6 p-5 md:min-h-48">
        <span className="bg-events-lime text-events-ink text-caption w-fit rounded-full px-3 py-1 font-semibold">
          {countdownLabel(event, now)}
        </span>
        <div>
          <p className="font-display text-display leading-none font-bold">
            {stamp.day}
          </p>
          <p className="font-display text-body-base font-semibold">
            {stamp.weekday}, {stamp.month}
          </p>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <div>
          <h2
            className="font-display text-heading-base font-bold"
            id="next-event-heading"
          >
            {event.title}
          </h2>
          <p className="text-body text-muted-foreground">
            {event.venue} · starts {formatTime(event.startsAt)}
          </p>
        </div>
        {sold ? (
          <Progress
            aria-label="Tickets sold"
            max={Math.max(sold.capacity, sold.sold, 1)}
            value={sold.sold}
          >
            <span className="text-body text-muted-foreground">
              Tickets sold
            </span>
            <span className="text-body ml-auto font-semibold tabular-nums">
              {sold.capacity > 0
                ? `${sold.sold} of ${sold.capacity}`
                : `${sold.sold} sold`}
            </span>
          </Progress>
        ) : null}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {sold && left !== null ? (
            <Fact
              label="Left to sell"
              value={left > 0 ? String(left) : "Sold out"}
            />
          ) : null}
          {row ? (
            <Fact label="Admitted so far" value={String(row.admitted)} />
          ) : null}
          {door ? (
            <>
              <Fact
                label="Door team"
                value={`${door.paired} of ${plural(door.links, "link")} opened`}
              />
              <Fact label="Gate phones" value={`${door.paired} paired`} />
            </>
          ) : null}
        </dl>
        <div className="flex flex-wrap gap-2">
          {ticketed ? (
            <>
              <Link
                className={cn(buttonVariants({ variant: "outline" }))}
                href={to("/orders")}
              >
                Orders
              </Link>
              <Link
                className={cn(buttonVariants({ variant: "outline" }))}
                href={to("/door")}
              >
                Door and box office
              </Link>
            </>
          ) : (
            <Link
              className={cn(buttonVariants({ variant: "outline" }))}
              href={to()}
            >
              Edit event
            </Link>
          )}
          {event.status === "published" ? (
            <Link
              className={cn(buttonVariants({ variant: "outline" }))}
              href={`/events/${encodeURIComponent(event.slug)}`}
            >
              View public page
            </Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function listingsSummary(counts: ListingCounts): string {
  const parts = [`${counts.upcoming} upcoming`];
  if (counts.drafts > 0) {
    parts.push(plural(counts.drafts, "draft"));
  }
  return parts.join(" · ");
}

/**
 * Organiser overview from the real listings API: the next event (tickets sold
 * against capacity, door team, gate phones), what is left before the night, and
 * the organiser's events. Settlement summaries feed the sold count and the
 * sales totals; `door` is the next event's volunteer links, or null when the
 * member cannot read them.
 */
export function OrganiserOverview({
  door = null,
  event = null,
  listings,
  notice = null,
  now,
  organiser,
  organisers = [],
  settlement = [],
  viewerAccount,
  viewerName,
}: {
  door?: DoorTeam | null;
  /** The event the member last opened, shown in the nav's event group. */
  event?: ShellEvent | null;
  listings: readonly ManagedEvent[];
  /** Shown above the page header, inside the shell (the verification notice). */
  notice?: React.ReactNode;
  now: Date;
  organiser: Organiser;
  organisers?: readonly OrganiserOption[];
  settlement?: readonly SettlementSummary[];
  viewerAccount: string | undefined;
  viewerName: string;
}) {
  const counts = countListings(listings, now);
  const recent = overviewOrder(listings, now).slice(0, RECENT_LIMIT);
  const next = nextEventOf(listings, now);
  const nextRow = next
    ? settlement.find((row) => row.listingId === next.id)
    : undefined;
  const todo = next ? todoBefore(next, nextRow, door) : [];

  return (
    <DashShell
      currentOrganiser={organiser.slug}
      event={event}
      eventName={organiser.name}
      organisers={organisers}
      viewerAccount={viewerAccount}
      viewerName={viewerName}
    >
      <div className="mx-auto max-w-6xl space-y-6">
        {notice}
        <PageHeader
          actions={
            <Link
              className={cn(buttonVariants({ size: "lg" }), "rounded-full")}
              href="/dash/events/new"
            >
              <CalendarPlus2 data-icon="inline-start" />
              Build event
            </Link>
          }
          description={`Listings for ${organiser.name}.`}
          title="Overview"
        />

        {next ? (
          <NextEventPanel door={door} event={next} now={now} row={nextRow} />
        ) : (
          <PageSection
            empty={{
              title: "No upcoming event.",
              description: "Build your next event to see its sales here.",
              link: { href: "/dash/events/new", label: "Build event" },
            }}
            isEmpty
            title="Next event"
          />
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {next ? (
            <PageSection
              className="lg:col-span-2"
              description={next.title}
              title="To do before the night"
            >
              <ul className="divide-border divide-y">
                {todo.map((item) => (
                  <li
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                    key={item.id}
                  >
                    <div className="min-w-0">
                      <p className="text-body font-semibold">{item.title}</p>
                      <p className="text-caption text-muted-foreground">
                        {item.detail}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <TodoTag status={item.status} />
                      {item.status === "needed" ? (
                        <Link
                          className={cn(buttonVariants({ variant: "outline" }))}
                          href={item.href as Route}
                        >
                          {item.linkLabel}
                        </Link>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </PageSection>
          ) : null}

          <PageSection
            actions={
              listings.length > RECENT_LIMIT ? (
                <Link
                  className="text-caption text-muted-foreground hover:underline"
                  href="/dash/events"
                >
                  All {listings.length} events
                </Link>
              ) : null
            }
            className={next ? undefined : "lg:col-span-3"}
            description={listingsSummary(counts)}
            empty={{
              title: "No events yet.",
              description: "Create your first one.",
              link: { href: "/dash/events/new", label: "Build event" },
            }}
            isEmpty={recent.length === 0}
            title="Your events"
          >
            <ul className="divide-border divide-y">
              {recent.map((listing) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  key={listing.id}
                >
                  <div className="min-w-0">
                    <Link
                      className="text-body font-semibold hover:underline"
                      href={`/dash/events/${encodeURIComponent(listing.id)}`}
                    >
                      {listing.title}
                    </Link>
                    <p className="text-caption text-muted-foreground">
                      {formatEventDate(listing.startsAt)}
                    </p>
                  </div>
                  <Badge variant={STATUS_BADGE[listing.status].variant}>
                    {STATUS_BADGE[listing.status].label}
                  </Badge>
                </li>
              ))}
            </ul>
          </PageSection>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <SalesPanel rows={settlement} />
          <SettlementPanel rows={settlement} />
        </div>
      </div>
    </DashShell>
  );
}
