import type {
  AnswerPublic,
  Criterion,
  InspectionDetail,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import type { Needs, Viewer } from "@/lib/inspections/answer";
import {
  byWhom,
  mayDecide,
  stillNeeded,
  undecided,
} from "@/lib/inspections/answer";
import {
  FAULT_WAITS,
  FINISH_CONFLICT,
  loadInspection,
} from "@/lib/inspections/data";
import {
  answerWords,
  isWithheld,
  SEVERITY_WORDS,
  valueWords,
  WHO_DECIDES,
} from "@/lib/inspections/words";
import { when } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Finish the inspection" };

const NEEDS_WORDS: Record<Needs, string> = {
  answer: "an answer",
  decision: "a decision",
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

/** A line of its own: the words of a person end as that person ended them. */
function Line({ children }: Readonly<{ children: ReactNode }>) {
  return children ? <p className="whitespace-pre-wrap">{children}</p> : null;
}

/** Two answers to one point, and nobody who saw the fault has decided. */
function BothAnswers({
  answer,
  criterion,
  faults,
  viewer,
}: {
  answer: AnswerPublic | undefined;
  criterion: Criterion;
  faults: AnswerPublic[];
  viewer: Viewer;
}) {
  return (
    <>
      {answer ? (
        <Line>{`It counts as: ${answerWords(criterion, answer)}`}</Line>
      ) : null}
      {faults.map((fault) => (
        <div key={fault.client_key}>
          <Line>
            {`Reported too, ${when(fault.client_time)}${byWhom(fault, viewer)}: ${answerWords(criterion, fault)}`}
          </Line>
          <Line>{fault.note}</Line>
        </div>
      ))}
      <p>
        {faults.every((fault) => mayDecide(fault, viewer))
          ? "Open the point, look at both and answer it again."
          : WHO_DECIDES}
      </p>
    </>
  );
}

/** How serious and where, but not of what somebody may not read. */
function Level({
  answer,
  criterion,
  viewer,
}: {
  answer: AnswerPublic;
  criterion: Criterion;
  viewer: Viewer;
}) {
  const level = answer.severity ?? criterion.severity ?? "medium";
  return mayDecide(answer, viewer) ? (
    <p>
      {SEVERITY_WORDS[level]}
      {answer.location ? `, ${answer.location}` : ""}
    </p>
  ) : null;
}

function Faults({
  here,
  points,
  viewer,
}: {
  here: string;
  points: Point[];
  viewer: Viewer;
}) {
  return points.length === 0 ? null : (
    <Part title="Faults">
      {points.map(({ answer, criterion }) =>
        answer ? (
          <PointLink criterion={criterion} here={here} key={criterion.key}>
            <Line>{valueWords(criterion, answer)}</Line>
            <Level answer={answer} criterion={criterion} viewer={viewer} />
            <Line>{answer.known_finding_id ? "Reported before" : null}</Line>
            <Line>{answer.note}</Line>
            <Line>
              {answer.immediate_action
                ? `Done at once: ${answer.immediate_action}`
                : null}
            </Line>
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
          <Line>
            {answer ? answerWords(criterion, answer) : "Not answered"}
          </Line>
          <Line>{answer?.note}</Line>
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
  may,
  name,
  userId,
  withheld,
}: {
  action: string;
  here: string;
  inspection: InspectionDetail;
  may: boolean;
  name: string;
  userId: string;
  /** The notes and photos are not for this person, so the page can't judge them. */
  withheld: boolean;
}) {
  const viewer = { id: userId, withheld };
  const criteria = inspection.sections.flatMap((s) => s.criteria);
  const answers = new Map(inspection.answers.map((a) => [a.criterion_key, a]));
  const points = criteria.map((criterion) => ({
    answer: answers.get(criterion.key),
    criterion,
  }));
  const of = (result: AnswerPublic["result"] | undefined) =>
    points.filter(({ answer }) => answer?.result === result);
  const needed = stillNeeded(
    criteria,
    inspection.answers,
    (key) => undecided(inspection, key).length > 0
  ).filter(
    ({ criterion, needs }) =>
      needs === "answer" ||
      needs === "decision" ||
      // Of what others answered the notes and photos may be hidden, not missing.
      mayDecide(answers.get(criterion.key) ?? {}, viewer)
  );
  const missing = new Set(needed.map(({ criterion }) => criterion.key));
  return (
    <>
      {withheld ? (
        <p>
          This inspection is about the work of one person. Your role does not
          show its place, or the notes and photos of others, so you sign without
          seeing them. If one is still missing, ask whoever started the
          inspection to add it.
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
              {needs === "decision" ? (
                <BothAnswers
                  answer={answers.get(criterion.key)}
                  criterion={criterion}
                  faults={undecided(inspection, criterion.key)}
                  viewer={viewer}
                />
              ) : null}
            </PointLink>
          ))}
        </Part>
      ) : null}
      <Faults here={here} points={of("fail")} viewer={viewer} />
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
      words={({ inspection }) => ({
        "inspection-finish": {
          conflict: inspection.replaced_answers.some((a) => a.needs_decision)
            ? FAULT_WAITS
            : FINISH_CONFLICT,
        },
      })}
    >
      {({ inspection, may }) => {
        const withheld = isWithheld(inspection, userId, may.persons);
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
                may={may.finish}
                name={name}
                userId={userId}
                withheld={withheld}
              />
            )}
          </>
        );
      }}
    </ReportFrame>
  );
}
