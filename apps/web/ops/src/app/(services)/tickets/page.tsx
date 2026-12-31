import type { Metadata, Route } from "next";
import Link from "next/link";
import { TicketFrame } from "@/components/tickets/frame";
import {
  Choices,
  Pages,
  pageNumber,
  TicketList,
} from "@/components/tickets/parts";
import { ReportLink } from "@/components/tickets/report-link";
import { getOptions, listMine } from "@/lib/tickets/api";
import { KINDS } from "@/lib/tickets/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Tickets" };

const address = (closed: boolean, page = 1) => {
  const query = new URLSearchParams({
    ...(closed ? { closed: "1" } : {}),
    ...(page > 1 ? { page: String(page) } : {}),
  }).toString();
  return query ? `/tickets?${query}` : "/tickets";
};

/** The lists of the teams this person is in, with what waits. */
function Teams({
  teams,
}: {
  teams: Awaited<ReturnType<typeof getOptions>>["teams"];
}) {
  if (teams.length === 0) return null;
  return (
    <section aria-labelledby="teams" className="space-y-3">
      <h2 className="text-lg font-semibold" id="teams">
        {teams.length === 1 ? "Your team's list" : "Your teams' lists"}
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {teams.map(({ in_progress, kind, received }) => (
          <li key={kind}>
            <Link
              className="bg-card hover:bg-accent focus-visible:ring-ring block min-h-20 rounded-lg border p-4 outline-none focus-visible:ring-2"
              href={`/tickets/team/${kind}` as Route}
            >
              <span className="block font-semibold">{KINDS[kind].team}</span>
              <span className="text-muted-foreground block">
                {received} new, {in_progress} being handled
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ closed?: string; page?: string | string[] }>;
}) {
  const query = await searchParams;
  const closed = query.closed === "1";
  const page = pageNumber(query.page);
  return TicketFrame({
    here: address(closed, page),
    path: "/tickets",
    read: (token) =>
      Promise.all([getOptions(token), listMine(token, { closed, page })]),
    children: ([{ teams }, mine], { userId }) => (
      <>
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold">Tickets</h1>
            <p className="text-muted-foreground max-w-prose">
              Report what is broken, missing or unclear, and see when it is
              done.
            </p>
          </div>
          <ReportLink />
        </header>
        <Teams teams={teams} />
        <section aria-labelledby="mine" className="space-y-3">
          <h2 className="text-lg font-semibold" id="mine">
            My tickets
          </h2>
          <Choices
            items={[
              { current: !closed, href: address(false), name: "Open" },
              { current: closed, href: address(true), name: "Closed" },
            ]}
            label="My tickets"
          />
          <TicketList
            empty={
              closed
                ? "None of your tickets is closed yet."
                : "You have no open tickets."
            }
            me={userId}
            tickets={mine.data}
          />
          <Pages
            address={(to) => address(closed, to)}
            count={mine.count}
            page={page}
          />
        </section>
      </>
    ),
  });
}
