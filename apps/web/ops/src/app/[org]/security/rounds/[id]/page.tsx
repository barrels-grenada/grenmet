import { Check, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadRound } from "@/lib/guarding/data";
import { count, nameOf } from "@/lib/guarding/words";
import { clock, when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Round" };

type Round = Extract<
  Awaited<ReturnType<typeof loadRound>>,
  { kind: "ok" }
>["data"]["round"];
type Point = Round["points"][number];

function State({ point }: Readonly<{ point: Point }>) {
  if (!(point.result && point.checked_at)) return <p>Not checked yet.</p>;
  const problem = point.result === "problem";
  const Icon = problem ? TriangleAlert : Check;
  return (
    <p className="flex items-center gap-1.5">
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {problem ? "Problem, reported at" : "In order at"}{" "}
      {clock(point.checked_at)}
    </p>
  );
}

function CheckPoint({
  action,
  point,
}: Readonly<{ action: string; point: Point }>) {
  if (point.result === "problem") return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      {point.result === null ? (
        <KeptForm action={action}>
          <input name="point" type="hidden" value={point.id} />
          <button className={BUTTON} name="result" type="submit" value="ok">
            In order<span className="sr-only">: {point.name}</span>
          </button>
        </KeptForm>
      ) : null}
      <Fold title="Problem">
        <KeptForm action={action} className={CARD}>
          <input name="point" type="hidden" value={point.id} />
          <input name="result" type="hidden" value="problem" />
          <label className="block">
            What is wrong at {point.name}
            <textarea
              className={FIELD}
              maxLength={5000}
              name="text"
              required
              rows={4}
            />
            <span className="text-muted-foreground">
              This becomes a security report. It cannot be changed later, only
              added to.
            </span>
          </label>
          <button className={BUTTON} type="submit">
            Report the problem
          </button>
        </KeptForm>
      </Fold>
    </div>
  );
}

function Finish({ action, left }: Readonly<{ action: string; left: number }>) {
  if (left === 0) {
    return (
      <KeptForm action={action}>
        <button className={BUTTON} type="submit">
          Finish the round
        </button>
      </KeptForm>
    );
  }
  return (
    <Fold title="Stop before the end">
      <KeptForm action={action} className={CARD}>
        <label className="block">
          Why you stop, with {count(left, "point")} not checked
          <textarea
            className={FIELD}
            maxLength={500}
            name="reason"
            required
            rows={2}
          />
        </label>
        <button className={BUTTON} type="submit">
          Stop the round
        </button>
      </KeptForm>
    </Fold>
  );
}

export default async function RoundPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/security`;
  const api = `/api/org${base}/rounds/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadRound(token, org, id)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/rounds/${id}`}
      title="round"
      what="Rounds"
    >
      {({ can, round, userId }) => {
        const mine =
          !round.finished_at &&
          round.officer.user_id === userId &&
          can.has("guarding.rounds.write");
        return (
          <>
            <a className={LINK} href={`${base}?airport=${round.airport}`}>
              Security
            </a>
            <h1 className="text-2xl font-semibold break-words">
              {round.patrol_name}
            </h1>
            <p className="break-words">
              {mine ? "You" : nameOf(round.officer)} started at{" "}
              {when(round.started_at)}. {round.points_checked} of{" "}
              {count(round.points_total, "point")} checked.
            </p>
            {round.finished_at ? (
              <p className="break-words">
                {round.stopped_reason
                  ? `Stopped early at ${when(round.finished_at)}: ${round.stopped_reason}`
                  : `Finished at ${when(round.finished_at)}.`}
              </p>
            ) : null}
            <ol className="divide-y">
              {round.points.map((point) => (
                <li className="space-y-3 py-4" key={point.id}>
                  <h2 className="font-semibold break-words">
                    {point.position}. {point.name}
                  </h2>
                  <State point={point} />
                  {mine ? (
                    <CheckPoint action={`${api}/point`} point={point} />
                  ) : null}
                </li>
              ))}
            </ol>
            {mine ? (
              <Finish
                action={`${api}/finish`}
                left={round.points_total - round.points_checked}
              />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
