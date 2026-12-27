import type {
  AnswerPublic,
  Criterion,
  InspectionDetail,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { answerWords } from "@/components/inspections/record";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import type { Needs } from "@/lib/inspections/answer";
import { stillNeeded } from "@/lib/inspections/answer";
import { FINISH_CONFLICT, loadInspection } from "@/lib/inspections/data";
import { SEVERITY_WORDS } from "@/lib/inspections/words";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Finish the inspection" };

const NEEDS_WORDS: Record<Needs, string> = {
  answer: "an answer",
  note: "a note",
  photo: "a photo",
};

interface Point {
  answer: AnswerPublic | undefined;
  criterion: Criterion;
}

function Part({
  children,
  title,
}: Readonly<{ children: ReactNode; title: string }>) {
  return (
    <section aria-label={title}>
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className="divide-y">{children}</ul>
    </section>
  );
}

function PointLink({
  children,
  criterion,
  here,
}: Readonly<{ children: ReactNode; criterion: Criterion; here: string }>) {
  return (
    <li className="py-3">
      <a
        className="inline-flex min-h-11 items-center underline underline-offset-2"
        href={`${here}#point-${criterion.key}`}
      >
        {criterion.label}
      </a>
      <div className="break-words">{children}</div>
    </li>
  );
}

function Faults({ here, points }: { here: string; points: Point[] }) {
  return points.length === 0 ? null : (
    <Part title="Faults">
      {points.map(({ answer, criterion }) =>
        answer ? (
          <PointLink criterion={criterion} here={here} key={criterion.key}>
            <p>
              {
                SEVERITY_WORDS[
                  answer.severity ?? criterion.severity ?? "medium"
                ]
              }
              {answer.location ? `, ${answer.location}` : ""}
              {answer.known_finding_id ? ". Reported before." : ""}
            </p>
            {answer.note ? <p>{answer.note}</p> : null}
          </PointLink>
        ) : null
      )}
    </Part>
  );
}

function Others({
  here,
  points,
  title,
}: {
  here: string;
  points: Point[];
  title: string;
}) {
  return points.length === 0 ? null : (
    <Part title={title}>
      {points.map(({ answer, criterion }) => (
        <PointLink criterion={criterion} here={here} key={criterion.key}>
          {answer ? answerWords(criterion, answer) : "Not answered"}
          {answer?.note ? `. ${answer.note}` : ""}
        </PointLink>
      ))}
    </Part>
  );
}

function Sign({
  action,
  inspection,
  name,
}: {
  action: string;
  inspection: InspectionDetail;
  name: string;
}) {
  return (
    <KeptForm
      action={action}
      className="bg-card space-y-4 rounded-md border p-4"
    >
      <input
        name="answer_keys"
        type="hidden"
        value={JSON.stringify(inspection.answers.map((a) => a.client_key))}
      />
      <p>
        After you sign, nobody can change the answers. Each new fault above is
        reported for repair.
      </p>
      <label className="block">
        Type your name to sign. You are signed in as {name}.
        <input
          autoComplete="off"
          className={FIELD}
          maxLength={120}
          name="signature_name"
          required
        />
      </label>
      <button className={BUTTON} type="submit">
        Sign and finish
      </button>
    </KeptForm>
  );
}

function Review({
  action,
  here,
  inspection,
  isWithheld,
  may,
  name,
}: {
  action: string;
  here: string;
  inspection: InspectionDetail;
  /** The notes and photos are not for this person, so the page can't judge them. */
  isWithheld: boolean;
  may: boolean;
  name: string;
}) {
  const criteria = inspection.sections.flatMap((s) => s.criteria);
  const answers = new Map(inspection.answers.map((a) => [a.criterion_key, a]));
  const points = criteria.map((criterion) => ({
    answer: answers.get(criterion.key),
    criterion,
  }));
  const of = (result: AnswerPublic["result"] | undefined) =>
    points.filter(({ answer }) => answer?.result === result);
  const needed = stillNeeded(criteria, inspection.answers).filter(
    ({ needs }) => needs === "answer" || !isWithheld
  );
  const missing = new Set(needed.map(({ criterion }) => criterion.key));
  return (
    <>
      {isWithheld ? (
        <p>
          This inspection is about the work of one person. Your role does not
          show its notes and photos, so you sign without seeing them. If one is
          still missing, ask whoever started the inspection to add it.
        </p>
      ) : null}
      {inspection.status === "paused" ? (
        <p>
          This inspection is paused.{" "}
          {needed.length > 0
            ? "Somebody who may fill it in has to go on with it first."
            : "It can be finished all the same."}
        </p>
      ) : null}
      {needed.length > 0 ? (
        <Part title="Still needed before you can finish">
          {needed.map(({ criterion, needs }) => (
            <PointLink
              criterion={criterion}
              here={here}
              key={`${criterion.key} ${needs}`}
            >
              Needs {NEEDS_WORDS[needs]}
            </PointLink>
          ))}
        </Part>
      ) : null}
      <Faults here={here} points={of("fail")} />
      <Others here={here} points={of("not_checked")} title="Not checked" />
      <Others
        here={here}
        points={of("not_applicable")}
        title="Does not apply here"
      />
      <Others
        here={here}
        points={of(undefined).filter((p) => !missing.has(p.criterion.key))}
        title="Left out (optional)"
      />
      <Others here={here} points={of("pass")} title="In order" />
      {needed.length === 0 && may ? (
        <Sign action={action} inspection={inspection} name={name} />
      ) : null}
      {may ? null : (
        <p>Your role may not finish an inspection. Ask somebody who may.</p>
      )}
    </>
  );
}

export default async function FinishInspectionPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const path = `/${org}/inspections/${id}/finish`;
  const { name, userId } = await requireSession(path);
  const one = `${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}`;
  const here = `/${one}`;
  return (
    <ReportFrame
      load={(token) => loadInspection(token, org, id)}
      org={org}
      part="Inspections"
      path={path}
      title="inspection"
      what="The inspection"
      words={{ "inspection-finish": { conflict: FINISH_CONFLICT } }}
    >
      {({ inspection, may }) => {
        // FastAPI leaves the notes out then, and checks them itself.
        const isWithheld =
          inspection.subject?.kind === "person_work" &&
          !may.persons &&
          inspection.started_by !== userId;
        return (
          <>
            <a className={LINK} href={here}>
              Back to the checklist
            </a>
            <header>
              <h1 className="text-2xl font-semibold break-words">
                Look it over: {inspection.template_name}
              </h1>
              {inspection.location ? <p>{inspection.location}</p> : null}
            </header>
            {inspection.status === "finished" ? (
              <p>This inspection is finished already.</p>
            ) : (
              <Review
                action={`/api/org/${one}/finish`}
                here={here}
                inspection={inspection}
                isWithheld={isWithheld}
                may={may.finish}
                name={name}
              />
            )}
          </>
        );
      }}
    </ReportFrame>
  );
}
