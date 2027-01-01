import type { TicketDetailPublic } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { LINK } from "@/components/report-frame";
import { TicketFrame } from "@/components/tickets/frame";
import { State } from "@/components/tickets/parts";
import { Steps, Write } from "@/components/tickets/steps";
import { when } from "@/lib/report-format";
import { getOptions, getTicket, listTeamPeople } from "@/lib/tickets/api";
import { KINDS, nameOf, standing, whatHappened } from "@/lib/tickets/words";

export const dynamic = "force-dynamic";

/** Never the person's own words: a tab, a history list and a shared screen show it. */
export const metadata: Metadata = { title: "Ticket" };

/** What the team wrote when it finished: the answer the reporter came for. */
function Outcome({ ticket }: { ticket: TicketDetailPublic }) {
  const last = ticket.events.findLast(({ action }) => action === "finished");
  if (ticket.state !== "done" || !last?.text) return null;
  return (
    <section
      aria-label="What was done"
      className="border-primary space-y-1 rounded-lg border p-4"
    >
      <p className="text-muted-foreground text-sm">What was done</p>
      <p className="max-w-prose text-lg wrap-anywhere whitespace-pre-wrap">
        {last.text}
      </p>
    </section>
  );
}

/** The ticket, and for its team who else can take it. */
async function read(token: string, id: string) {
  const [ticket, options] = await Promise.all([
    getTicket(token, id),
    getOptions(token),
  ]);
  const people = ticket.can.assign
    ? await listTeamPeople(token, ticket.kind).then(
        ({ data }) => data,
        () => null
      )
    : [];
  return { options, people, ticket };
}

function Report({ me, ticket }: { me: string; ticket: TicketDetailPublic }) {
  const facts = [
    { name: "Where", text: ticket.place },
    { name: "About", text: KINDS[ticket.kind].name },
    { name: "Reported by", text: nameOf(ticket.reporter, me) },
    { name: "Reported", text: when(ticket.reported_at) },
  ];
  return (
    <section
      aria-label="What was reported"
      className="bg-card space-y-4 rounded-lg border p-4"
    >
      <p className="max-w-prose text-lg wrap-anywhere whitespace-pre-wrap">
        {ticket.what}
      </p>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {facts.map(({ name, text }) => (
          <div className="min-w-0" key={name}>
            <dt className="text-muted-foreground text-sm">{name}</dt>
            <dd className="wrap-anywhere">{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function History({ me, ticket }: { me: string; ticket: TicketDetailPublic }) {
  return (
    <ol className="divide-y border-y">
      {ticket.events.map((event) => (
        <li className="space-y-1 py-3" key={event.id}>
          <p className="flex flex-wrap items-baseline justify-between gap-x-4">
            <span className="font-medium wrap-anywhere">
              {whatHappened(event, me)}
            </span>
            <time className="text-muted-foreground text-sm" dateTime={event.at}>
              {when(event.at)}
            </time>
          </p>
          {event.text ? (
            <p className="max-w-prose wrap-anywhere whitespace-pre-wrap">
              {event.text}
            </p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export default async function TicketPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return TicketFrame({
    path: `/tickets/${id}`,
    read: (token) => read(token, id),
    children: ({ options, people, ticket }, { userId: me }) => {
      const inTeam = options.teams.some(({ kind }) => kind === ticket.kind);
      const others = options.kinds
        .filter(({ kind, open }) => open && kind !== ticket.kind)
        .map(({ kind }) => kind);
      return (
        <>
          <nav aria-label="Lists" className="flex flex-wrap gap-2">
            {inTeam ? (
              <Link
                className={LINK}
                href={`/tickets/team/${ticket.kind}` as Route}
              >
                List of {KINDS[ticket.kind].team}
              </Link>
            ) : null}
            {ticket.is_mine || !inTeam ? (
              <Link className={LINK} href={"/tickets" as Route}>
                My tickets
              </Link>
            ) : null}
          </nav>
          <header className="space-y-1">
            <h1 className="text-2xl font-semibold">
              Ticket {ticket.reference}
            </h1>
            <p>
              <State state={ticket.state} />
            </p>
            <p className="text-muted-foreground max-w-prose">
              {standing(ticket, me)}
            </p>
          </header>
          <Outcome ticket={ticket} />
          {/* On a phone the steps come before the history; on a computer beside it. */}
          <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr]">
            <Report me={me} ticket={ticket} />
            <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
              <Steps kinds={others} me={me} people={people} ticket={ticket} />
            </div>
            <section aria-labelledby="history" className="space-y-4">
              <h2 className="text-lg font-semibold" id="history">
                History
              </h2>
              <History me={me} ticket={ticket} />
              <Write ticket={ticket} />
            </section>
          </div>
        </>
      );
    },
  });
}
