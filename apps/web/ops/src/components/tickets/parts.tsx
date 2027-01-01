import type { TicketPublic, TicketState } from "@barrelsgd/api-client";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import { Ban, Circle, CircleCheck, CircleDot } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { LINK } from "@/components/report-frame";
import { when } from "@/lib/report-format";
import { PAGE_SIZE } from "@/lib/tickets/api";
import { KINDS, nameOf, STATES } from "@/lib/tickets/words";

const ICONS: Record<TicketState, LucideIcon> = {
  received: Circle,
  in_progress: CircleDot,
  done: CircleCheck,
  withdrawn: Ban,
};

/** The state in words, with a sign of its own shape: never by colour alone. */
export function State({ state }: { state: TicketState }) {
  const Icon = ICONS[state];
  return (
    <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap">
      <Icon
        aria-hidden="true"
        className={cn(
          "size-4 shrink-0",
          state === "in_progress" && "text-primary",
          state === "withdrawn" && "text-muted-foreground"
        )}
      />
      {STATES[state]}
    </span>
  );
}

/** One ticket of a list. `team` shows who reported it, and otherwise the kind. */
function Row({
  me,
  team,
  ticket,
}: {
  me: string;
  team: boolean;
  ticket: TicketPublic;
}) {
  const { assignee, state } = ticket;
  const about = team
    ? `Reported by ${nameOf(ticket.reporter, me)}`
    : KINDS[ticket.kind].name;
  const who = assignee && state === "in_progress" ? nameOf(assignee, me) : null;
  return (
    <li>
      <Link
        className="hover:bg-accent focus-visible:ring-ring block space-y-1.5 px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
        href={`/tickets/${ticket.id}` as Route}
      >
        <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
          <State state={state} />
          <span className="text-muted-foreground tabular-nums">
            {ticket.reference}
          </span>
        </span>
        <span className="line-clamp-2 font-medium wrap-anywhere">
          {ticket.what}
        </span>
        <span className="text-muted-foreground block text-sm wrap-anywhere">
          {ticket.place}. {about}, {when(ticket.reported_at)}.
          {who ? ` ${who} ${who === "You" ? "have" : "has"} it.` : null}
        </span>
      </Link>
    </li>
  );
}

export function TicketList({
  empty,
  me,
  team = false,
  tickets,
}: {
  empty: string;
  me: string;
  team?: boolean;
  tickets: readonly TicketPublic[];
}) {
  if (tickets.length === 0) {
    return (
      <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-6">
        {empty}
      </p>
    );
  }
  return (
    <ul className="bg-card divide-y overflow-hidden rounded-lg border">
      {tickets.map((ticket) => (
        <Row key={ticket.id} me={me} team={team} ticket={ticket} />
      ))}
    </ul>
  );
}

/** The parts of a list as links, so they work without scripts and can be kept. */
export function Choices({
  items,
  label,
}: {
  items: readonly {
    count?: number;
    current: boolean;
    href: string;
    name: string;
  }[];
  label: string;
}) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-2">
        {items.map(({ count, current, href, name }) => (
          <li key={href}>
            <Link
              aria-current={current ? "page" : undefined}
              className={cn(
                "focus-visible:ring-ring inline-flex min-h-11 items-center rounded-md border px-4 tabular-nums outline-none focus-visible:ring-2",
                current
                  ? "border-primary bg-primary text-primary-foreground font-medium"
                  : "hover:bg-muted"
              )}
              href={href as Route}
            >
              {count === undefined ? name : `${name} ${count}`}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Older and newer, only when there is more than one page. */
export function Pages({
  address,
  count,
  label = "Pages of the list",
  page,
  size = PAGE_SIZE,
}: {
  address: (page: number) => string;
  count: number;
  label?: string;
  page: number;
  size?: number;
}) {
  const last = Math.max(1, Math.ceil(count / size));
  if (last === 1 && page === 1) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-3">
      {page > 1 ? (
        <Link
          className={LINK}
          href={address(Math.min(page - 1, last)) as Route}
        >
          Previous
        </Link>
      ) : null}
      <span>
        Page {page} of {last}
      </span>
      {page < last ? (
        <Link className={LINK} href={address(page + 1) as Route}>
          Next
        </Link>
      ) : null}
    </nav>
  );
}

const DIGITS = /^[1-9]\d{0,3}$/u;

/** The page number of an address; anything else is the first page. */
export function pageNumber(value: string | string[] | undefined): number {
  return typeof value === "string" && DIGITS.test(value) ? Number(value) : 1;
}
