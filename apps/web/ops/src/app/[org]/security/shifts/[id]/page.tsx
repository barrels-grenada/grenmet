import type { Metadata } from "next";
import type { StandingData } from "@/components/guarding/standing";
import { Standing } from "@/components/guarding/standing";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import type { Board } from "@/lib/guarding/data";
import { loadShift } from "@/lib/guarding/data";
import { nameOf } from "@/lib/guarding/words";
import { airportName, when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Security shift" };

type Shift = Extract<
  Awaited<ReturnType<typeof loadShift>>,
  { kind: "ok" }
>["data"]["shift"];

const ofBoard = (board: Board): StandingData => ({
  patrols: board.patrols.map((p) => ({ ...p, key: p.id })),
  posts: board.posts.map(({ id, name, note, officers }) => ({
    key: id,
    name,
    note: note?.text,
    people: officers,
  })),
  reportsOpen: board.reports_open,
});

const ofSummary = (summary: NonNullable<Shift["summary"]>): StandingData => ({
  patrols: summary.patrols.map((p) => ({ ...p, key: p.patrol_id })),
  posts: summary.posts.map(({ name, note, officers, post_id }) => ({
    key: post_id,
    name,
    note,
    people: officers,
  })),
  reportsOpen: summary.reports_open,
  reportsWritten: summary.reports_written,
});

function HandOver({ action }: Readonly<{ action: string }>) {
  return (
    <KeptForm action={action} className="max-w-xl space-y-4">
      <label className="block">
        What the next shift has to know
        <textarea className={FIELD} maxLength={2000} name="note" rows={5} />
        <span className="text-muted-foreground">
          The posts, rounds and numbers above are kept with it by themselves.
          Everybody with a Security role at this airport can read this: write
          details of a case in its report.
        </span>
      </label>
      <button className={BUTTON} type="submit">
        Hand the shift over
      </button>
    </KeptForm>
  );
}

function Accept({ action, own }: Readonly<{ action: string; own: boolean }>) {
  return (
    <KeptForm action={action} className="max-w-xl space-y-4">
      {own ? (
        <label className="block">
          You handed this shift over yourself. Why nobody else can accept it
          <textarea
            className={FIELD}
            maxLength={500}
            name="alone_reason"
            required
            rows={2}
          />
          <span className="text-muted-foreground">
            Only when nobody else is on duty. The reason stays on the record.
          </span>
        </label>
      ) : null}
      <button className={BUTTON} type="submit">
        I have read this and accept the handover
      </button>
    </KeptForm>
  );
}

function Accepted({ shift }: Readonly<{ shift: Shift }>) {
  if (!shift.accepted_at) return <p>Nobody has accepted this handover yet.</p>;
  return (
    <p className="break-words">
      Accepted by {nameOf(shift.accepted_by)} on {when(shift.accepted_at)}.
      {shift.accepted_alone
        ? ` The same person handed over and accepted: ${shift.accepted_alone}`
        : ""}
    </p>
  );
}

export default async function ShiftPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/security`;
  const api = `/api/org${base}/shifts/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadShift(token, org, id)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/shifts/${id}`}
      title="security shift"
      what="Security shifts"
    >
      {({ can, now, shift, userId }) => (
        <>
          <a className={LINK} href={`${base}?airport=${shift.airport}`}>
            Security
          </a>
          <h1 className="text-2xl font-semibold">Security shift</h1>
          <p className="break-words">
            {airportName(shift.airport)}. {nameOf(shift.started_by)} started it
            on {when(shift.started_at)}.
          </p>
          {shift.handed_over_at ? (
            <>
              <p className="break-words">
                {nameOf(shift.handed_over_by)} handed it over on{" "}
                {when(shift.handed_over_at)}.
              </p>
              <Accepted shift={shift} />
              <section aria-labelledby="note" className="space-y-2">
                <h2 className="text-lg font-semibold" id="note">
                  For the next shift
                </h2>
                <p className="break-words whitespace-pre-wrap">
                  {shift.note ?? "Nothing was written."}
                </p>
              </section>
            </>
          ) : null}
          <section aria-labelledby="standing" className="space-y-3">
            <h2 className="text-lg font-semibold" id="standing">
              {shift.handed_over_at
                ? "How things stood at the handover"
                : "How things stand now"}
            </h2>
            {shift.summary ? (
              <Standing data={ofSummary(shift.summary)} />
            ) : null}
            {now ? <Standing data={ofBoard(now)} /> : null}
          </section>
          {!shift.handed_over_at && can.has("guarding.shifts.handover") ? (
            <HandOver action={`${api}/handover`} />
          ) : null}
          {shift.handed_over_at &&
          !shift.accepted_at &&
          can.has("guarding.shifts.accept") ? (
            <Accept
              action={`${api}/accept`}
              own={shift.handed_over_by?.user_id === userId}
            />
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
