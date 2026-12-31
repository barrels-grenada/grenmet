import type { TicketKind, TicketState } from "@barrelsgd/api-client";
import { ticketKind } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LiveRefresh } from "@/components/live-refresh";
import { TicketFrame } from "@/components/tickets/frame";
import {
  Choices,
  Pages,
  pageNumber,
  TicketList,
} from "@/components/tickets/parts";
import { getOptions, listTeam } from "@/lib/tickets/api";
import { KINDS } from "@/lib/tickets/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Team list" };

/** The parts of a team's list, by the word in the address. */
const PARTS = {
  new: {
    empty: "Nothing new. Everything has been taken.",
    mine: false,
    name: "New",
    state: "received",
  },
  mine: {
    empty: "You are handling nothing at the moment.",
    mine: true,
    name: "With me",
    state: "in_progress",
  },
  handled: {
    empty: "Nobody is handling a ticket at the moment.",
    mine: false,
    name: "Being handled",
    state: "in_progress",
  },
  done: {
    empty: "No ticket is done yet.",
    mine: false,
    name: "Done",
    state: "done",
  },
  withdrawn: {
    empty: "Nobody has taken a ticket back.",
    mine: false,
    name: "No longer needed",
    state: "withdrawn",
  },
} as const satisfies Record<
  string,
  { empty: string; mine: boolean; name: string; state: TicketState }
>;

type Part = keyof typeof PARTS;

const isKind = (value: string): value is TicketKind =>
  Object.hasOwn(ticketKind, value);
const isPart = (value: string | undefined): value is Part =>
  value !== undefined && Object.hasOwn(PARTS, value);

export default async function TeamTicketsPage({
  params,
  searchParams,
}: {
  params: Promise<{ kind: string }>;
  searchParams: Promise<{ page?: string | string[]; show?: string }>;
}) {
  const { kind } = await params;
  if (!isKind(kind)) notFound();
  const query = await searchParams;
  const part = isPart(query.show) ? query.show : "new";
  const page = pageNumber(query.page);
  const path = `/tickets/team/${kind}`;
  const address = (show: Part, to = 1) => {
    const text = new URLSearchParams({
      ...(show === "new" ? {} : { show }),
      ...(to > 1 ? { page: String(to) } : {}),
    }).toString();
    return text ? `${path}?${text}` : path;
  };
  const { empty, mine, state } = PARTS[part];
  return TicketFrame({
    here: address(part, page),
    path,
    read: (token) =>
      Promise.all([
        getOptions(token),
        listTeam(token, kind, { mine, page, state }),
      ]),
    children: ([{ teams }, list], { userId }) => {
      const waiting = teams.find((team) => team.kind === kind);
      const counts: Partial<Record<Part, number>> = {
        handled: waiting?.in_progress,
        new: waiting?.received,
      };
      return (
        <>
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold">{KINDS[kind].team}</h1>
              <p className="text-muted-foreground">
                {KINDS[kind].name}: what people reported.
              </p>
            </div>
            <LiveRefresh />
          </header>
          <Choices
            items={Object.entries(PARTS).map(([show, { name }]) => ({
              count: counts[show as Part],
              current: show === part,
              href: address(show as Part),
              name,
            }))}
            label="Parts of the list"
          />
          <TicketList empty={empty} me={userId} team tickets={list.data} />
          <Pages
            address={(to) => address(part, to)}
            count={list.count}
            page={page}
          />
        </>
      );
    },
  });
}
