import type { Metadata } from "next";
import { LeavePost, PostCard } from "@/components/guarding/post-card";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import type { Board, Walking } from "@/lib/guarding/data";
import { airportFrom, loadBoard } from "@/lib/guarding/data";
import { airportQuery } from "@/lib/guarding/pages";
import { count, nameOf, roundWords } from "@/lib/guarding/words";
import { airportName, clock, when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Security" };

interface Part {
  api: string;
  base: string;
  board: Board;
  can: ReadonlySet<string>;
  walking: Walking;
}

/** What this person is doing now stands first: on a phone it is all they need. */
function Mine({ api, base, board }: Omit<Part, "walking">) {
  const here = board.posts.flatMap((post) =>
    post.officers.filter((o) => o.is_me).map((duty) => ({ duty, post }))
  )[0];
  if (!(here || board.my_round_id)) return null;
  return (
    <section
      aria-labelledby="mine"
      className="bg-card space-y-3 rounded-md border p-4"
    >
      <h2 className="text-lg font-semibold" id="mine">
        You
      </h2>
      {board.my_round_id ? (
        <a
          className={BUTTON}
          href={`${base}/rounds/${encodeURIComponent(board.my_round_id)}`}
        >
          Go on with your round
        </a>
      ) : null}
      {here && board.airport ? (
        <>
          <p className="break-words">
            You are at {here.post.name} since {clock(here.duty.since)}.
          </p>
          <LeavePost
            airport={board.airport}
            api={api}
            dutyId={here.duty.duty_id}
          />
        </>
      ) : null}
    </section>
  );
}

function Shift({
  airport,
  api,
  base,
  board,
  can,
}: Omit<Part, "walking"> & { airport: string }) {
  const { handover, shift } = board;
  const page = (id: string) => `${base}/shifts/${encodeURIComponent(id)}`;
  return (
    <section aria-labelledby="shift" className="space-y-3">
      <h2 className="text-lg font-semibold" id="shift">
        Shift
      </h2>
      {shift ? (
        <>
          <p className="break-words">
            {nameOf(shift.started_by)} started it on {when(shift.started_at)}.
          </p>
          {can.has("guarding.shifts.handover") ? (
            <a className={LINK} href={page(shift.id)}>
              Hand this shift over
            </a>
          ) : null}
        </>
      ) : (
        <p>No shift is started. Posts, rounds and reports work without one.</p>
      )}
      {!shift && can.has("guarding.shifts.start") ? (
        <KeptForm action={`${api}/register/shift`}>
          <input name="airport" type="hidden" value={airport} />
          <button className={BUTTON} type="submit">
            Start the shift
          </button>
        </KeptForm>
      ) : null}
      {handover?.handed_over_at ? (
        <p className="break-words">
          Last handover: {when(handover.handed_over_at)} by{" "}
          {nameOf(handover.handed_over_by)}.{" "}
          {handover.accepted_at
            ? `Accepted by ${nameOf(handover.accepted_by)}.`
            : "Nobody has accepted it yet."}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {handover ? (
          <a className={LINK} href={page(handover.id)}>
            Read the last handover
          </a>
        ) : null}
        <a className={LINK} href={`${base}/shifts?airport=${airport}`}>
          Earlier shifts
        </a>
      </div>
    </section>
  );
}

function Rounds({ api, base, board, can, walking }: Part) {
  return (
    <section aria-labelledby="rounds">
      <h2 className="text-lg font-semibold" id="rounds">
        Rounds
      </h2>
      <p className="text-muted-foreground">
        Counted from {when(board.counted_from)}
        {board.shift ? ", when the shift started." : "."}
      </p>
      {board.patrols.length === 0 ? <p>No patrols are set up.</p> : null}
      <ul className="divide-y">
        {board.patrols.map((patrol) => (
          <li className="space-y-2 py-4" key={patrol.id}>
            <h3 className="font-semibold break-words">{patrol.name}</h3>
            <p>
              {roundWords(patrol)}. {count(patrol.points, "point")}.
              {patrol.last_finished_at
                ? ` Last complete round: ${clock(patrol.last_finished_at)}.`
                : ""}
            </p>
            {can.has("guarding.rounds.write") && !board.my_round_id ? (
              <KeptForm
                action={`${api}/patrols/${encodeURIComponent(patrol.id)}/start`}
              >
                <button className={LINK} type="submit">
                  Start a round
                  <span className="sr-only">: {patrol.name}</span>
                </button>
              </KeptForm>
            ) : null}
          </li>
        ))}
      </ul>
      {walking.length > 0 ? (
        <>
          <h3 className="font-semibold">Under way now</h3>
          <ul className="divide-y">
            {walking.map((round) => (
              <li className="space-y-2 py-4" key={round.id}>
                <p className="break-words">
                  {round.patrol_name}: {nameOf(round.officer)}, since{" "}
                  {when(round.started_at)}.
                </p>
                <a
                  className={LINK}
                  href={`${base}/rounds/${encodeURIComponent(round.id)}`}
                >
                  Open this round
                  <span className="sr-only">
                    : {round.patrol_name}, {nameOf(round.officer)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function Airports({ base, board }: Pick<Part, "base" | "board">) {
  if (board.airports.length < 2) return null;
  return (
    <nav aria-label="Airports" className="flex flex-wrap gap-2">
      {board.airports.map((code) => (
        <a
          aria-current={code === board.airport ? "page" : undefined}
          className={`${LINK} aria-[current=page]:border-primary aria-[current=page]:font-semibold`}
          href={`${base}?airport=${code}`}
          key={code}
        >
          {airportName(code)}
        </a>
      ))}
    </nav>
  );
}

function noBoard(noAirport: boolean, manages: boolean) {
  if (noAirport) {
    return "The security manager has not chosen your airport yet, so there is no board to show. You can write a report.";
  }
  return manages
    ? "No posts or patrols are set up yet. Add the first ones under “Posts and patrols”."
    : "No posts or patrols are set up at your airport yet. The security manager adds them.";
}

export default async function SecurityPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ airport?: string }>;
}) {
  const { org } = await params;
  const airport = airportFrom((await searchParams).airport);
  const base = `/${encodeURIComponent(org)}/security`;
  const api = `/api/org${base}`;
  return (
    <ReportFrame
      load={(token) => loadBoard(token, org, airport)}
      org={org}
      part="Security shifts"
      path={`/${org}/security`}
      title="security"
      what="The Security board"
    >
      {({ board, can, people, walking }) => {
        const part = { api, base, board, can };
        return (
          <>
            <h1 className="text-2xl font-semibold">Security</h1>
            <Airports base={base} board={board} />
            <div className="flex flex-wrap gap-2">
              {can.has("guarding.reports.write") ? (
                <a
                  className={BUTTON}
                  href={`${base}/reports/new${airportQuery(board.airport)}`}
                >
                  Write a report
                </a>
              ) : null}
              <a className={LINK} href={`${base}/reports`}>
                {typeof board.reports_open === "number"
                  ? `Reports (${board.reports_open} open here)`
                  : "Your reports"}
              </a>
              {can.has("guarding.setup.read") ? (
                <a className={LINK} href={`${base}/setup`}>
                  Posts and patrols
                </a>
              ) : null}
            </div>
            <Mine {...part} />
            {board.airport ? (
              <>
                {board.airports.length > 1 ? null : (
                  <p>{airportName(board.airport)}</p>
                )}
                <Shift airport={board.airport} {...part} />
                <section aria-labelledby="posts">
                  <h2 className="text-lg font-semibold" id="posts">
                    Posts
                  </h2>
                  {board.posts.length === 0 ? (
                    <p>No posts are set up.</p>
                  ) : null}
                  <ul className="divide-y">
                    {board.posts.map((post) => (
                      <PostCard
                        airport={board.airport ?? ""}
                        api={api}
                        can={can}
                        key={post.id}
                        people={people}
                        post={post}
                      />
                    ))}
                  </ul>
                </section>
                <Rounds {...part} walking={walking} />
              </>
            ) : (
              <p className="max-w-xl">
                {noBoard(board.no_airport, can.has("guarding.setup.manage"))}
              </p>
            )}
          </>
        );
      }}
    </ReportFrame>
  );
}
