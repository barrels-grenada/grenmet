import { randomUUID } from "node:crypto";
import type { InspectionDetail } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { AnswerSheet } from "@/components/inspections/answer-sheet";
import { Answered, Findings, Outcome } from "@/components/inspections/record";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { ANSWER_CONFLICT, loadInspection } from "@/lib/inspections/data";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

// No name of a place or a person in the browser's title.
export const metadata: Metadata = { title: "Inspection" };

const photosAt = (org: string) => `/api/photos/${encodeURIComponent(org)}`;

function Points({
  inspection,
  org,
}: {
  inspection: InspectionDetail;
  org: string;
}) {
  const answers = new Map(inspection.answers.map((a) => [a.criterion_key, a]));
  return inspection.sections.map((section) => (
    <section aria-labelledby={`part-${section.key}`} key={section.key}>
      <h2 className="text-lg font-semibold" id={`part-${section.key}`}>
        {section.title}
      </h2>
      <ol className="divide-y">
        {section.criteria.map((criterion) => {
          const answer = answers.get(criterion.key);
          return (
            <li
              className="scroll-mt-20 space-y-2 py-4"
              id={`point-${criterion.key}`}
              key={criterion.key}
            >
              <h3 className="font-medium break-words">{criterion.label}</h3>
              {answer ? (
                <Answered
                  answer={answer}
                  criterion={criterion}
                  photos={photosAt(org)}
                />
              ) : (
                <p className="text-muted-foreground">Not answered</p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  ));
}

/** A browser without scripts gets one sentence for every refused answer. */
const NOT_SAVED =
  "The answer was not saved. A fault needs how serious it is; not checked and does not apply need a note that says why.";

function Sheet({
  inspection,
  org,
}: {
  inspection: InspectionDetail;
  org: string;
}) {
  const points = inspection.sections.flatMap((section) => section.criteria);
  return (
    <AnswerSheet
      action={`/api/org/${encodeURIComponent(org)}/inspections/${encodeURIComponent(inspection.id)}/answer`}
      answers={Object.fromEntries(
        inspection.answers.map((answer) => [answer.criterion_key, answer])
      )}
      known={inspection.open_findings}
      now={Date.now()}
      once={Object.fromEntries(points.map((p) => [p.key, randomUUID()]))}
      photos={photosAt(org)}
      place={inspection.location}
      sections={inspection.sections}
    />
  );
}

export default async function InspectionPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/inspections`;
  return (
    <ReportFrame
      load={(token) => loadInspection(token, org, id)}
      org={org}
      part="Inspections"
      path={`/${org}/inspections/${id}`}
      title="inspection"
      what="The inspection"
      words={{
        "inspection-answer": { conflict: ANSWER_CONFLICT, failed: NOT_SAVED },
      }}
    >
      {({ inspection, may }) => {
        const filling = inspection.status !== "finished" && may.write;
        return (
          <>
            <a className={LINK} href={base}>
              All inspections
            </a>
            <header>
              <h1 className="text-2xl font-semibold break-words">
                {inspection.template_name}
              </h1>
              {inspection.location ? (
                <p className="break-words">{inspection.location}</p>
              ) : null}
              <p className="text-muted-foreground">
                Started {when(inspection.started_at)}
                {inspection.started_by_name
                  ? ` by ${inspection.started_by_name}`
                  : ""}
                {inspection.due_at ? `, due ${when(inspection.due_at)}` : ""}
              </p>
            </header>
            {inspection.status === "finished" ? (
              <Outcome inspection={inspection} />
            ) : null}
            {filling ? (
              <Sheet inspection={inspection} org={org} />
            ) : (
              <Points inspection={inspection} org={org} />
            )}
            {inspection.status !== "finished" && (may.write || may.finish) ? (
              <a
                className={BUTTON}
                href={`${base}/${encodeURIComponent(id)}/finish`}
              >
                Look it over and finish
              </a>
            ) : null}
            <Findings findings={inspection.findings} />
          </>
        );
      }}
    </ReportFrame>
  );
}
