import { randomUUID } from "node:crypto";
import type { InspectionDetail } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { BESIDE } from "@/components/controls";
import { AnswerSheet } from "@/components/inspections/answer-sheet";
import {
  CorrectedNote,
  Corrections,
} from "@/components/inspections/corrections";
import {
  Answered,
  Findings,
  Outcome,
  SettledFaults,
  Undecided,
} from "@/components/inspections/record";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import type { Viewer } from "@/lib/inspections/answer";
import { undecided } from "@/lib/inspections/answer";
import {
  CORRECTION_CONFLICT,
  loadInspection,
  PAUSE_CONFLICT,
} from "@/lib/inspections/data";
import { isWithheld } from "@/lib/inspections/words";
import { when } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

// No name of a place or a person in the browser's title.
export const metadata: Metadata = { title: "Inspection" };

const photosAt = (org: string) => `/api/photos/${encodeURIComponent(org)}`;

function Points({
  inspection,
  org,
  viewer,
}: {
  inspection: InspectionDetail;
  org: string;
  viewer: Viewer;
}) {
  const answers = new Map(inspection.answers.map((a) => [a.criterion_key, a]));
  const corrected = new Set(inspection.corrections.map((c) => c.criterion_key));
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
              className="@container scroll-mt-20 py-4"
              id={`point-${criterion.key}`}
              key={criterion.key}
            >
              <div className={BESIDE}>
                <h3 className="font-medium break-words">{criterion.label}</h3>
                <div className="space-y-2">
                  {answer ? (
                    <Answered
                      answer={answer}
                      criterion={criterion}
                      photos={photosAt(org)}
                    />
                  ) : (
                    <p className="text-muted-foreground">Not answered</p>
                  )}
                  {inspection.status === "finished" ? null : (
                    <Undecided
                      criterion={criterion}
                      faults={undecided(inspection, criterion.key)}
                      photos={photosAt(org)}
                      viewer={viewer}
                    />
                  )}
                  <SettledFaults
                    criterion={criterion}
                    inspection={inspection}
                    photos={photosAt(org)}
                    viewer={viewer}
                  />
                  <CorrectedNote shown={corrected.has(criterion.key)} />
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  ));
}

function Sheet({
  inspection,
  org,
  viewer,
}: {
  inspection: InspectionDetail;
  org: string;
  viewer: Viewer;
}) {
  const points = inspection.sections.flatMap((section) => section.criteria);
  return (
    <AnswerSheet
      action={`/api/org/${encodeURIComponent(org)}/inspections/${encodeURIComponent(inspection.id)}/answer`}
      answers={Object.fromEntries(
        inspection.answers.map((answer) => [answer.criterion_key, answer])
      )}
      faults={Object.fromEntries(
        points.map(({ key }) => [key, undecided(inspection, key)])
      )}
      known={inspection.open_findings}
      now={Date.now()}
      once={Object.fromEntries(points.map((p) => [p.key, randomUUID()]))}
      photos={photosAt(org)}
      place={inspection.location}
      sections={inspection.sections}
      withheld={viewer.withheld}
    />
  );
}

function Head({ inspection }: { inspection: InspectionDetail }) {
  return (
    <header>
      <h1 className="text-2xl font-semibold break-words">
        {inspection.template_name}
      </h1>
      {inspection.location ? (
        <p className="break-words">{inspection.location}</p>
      ) : null}
      <p className="text-muted-foreground">
        Started {when(inspection.started_at)}
        {inspection.started_by_name ? ` by ${inspection.started_by_name}` : ""}
        {inspection.due_at ? `, due ${when(inspection.due_at)}` : ""}
      </p>
    </header>
  );
}

/** Pausing keeps every answer; the round itself still counts as under way. */
function Pause({ api, paused }: { api: string; paused: boolean }) {
  return (
    <KeptForm action={`${api}/${paused ? "resume" : "pause"}`} last>
      <button className={paused ? BUTTON : LINK} type="submit">
        {paused ? "Go on with the inspection" : "Pause the inspection"}
      </button>
    </KeptForm>
  );
}

/** What a paused one shows in the place of the form. */
function Paused({ api, may }: { api: string; may: boolean }) {
  return (
    <section aria-label="Paused" className="space-y-3">
      <p className="text-lg font-semibold">This inspection is paused</p>
      <p>The answers so far are saved.</p>
      {may ? <Pause api={api} paused /> : null}
    </section>
  );
}

function Corrected({
  api,
  inspection,
  may,
}: {
  api: string;
  inspection: InspectionDetail;
  may: boolean;
}) {
  return (
    <Corrections
      action={`${api}/correction`}
      corrections={inspection.corrections}
      criteria={inspection.sections.flatMap((section) => section.criteria)}
      may={may}
      once={randomUUID()}
    />
  );
}

export default async function InspectionPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const path = `/${org}/inspections/${id}`;
  const { userId } = await requireSession(path);
  const base = `/${encodeURIComponent(org)}/inspections`;
  return (
    <ReportFrame
      load={(token) => loadInspection(token, org, id)}
      org={org}
      part="Inspections"
      path={path}
      title="inspection"
      what="The inspection"
      words={{
        "inspection-correction": { conflict: CORRECTION_CONFLICT },
        "inspection-pause": { conflict: PAUSE_CONFLICT },
        "inspection-resume": { conflict: PAUSE_CONFLICT },
      }}
    >
      {({ inspection, may }) => {
        const { status } = inspection;
        const withheld = isWithheld(inspection, userId, may.persons);
        const viewer = { id: userId, withheld };
        const filling = status === "in_progress" && may.write;
        const api = `/api/org/${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}`;
        return (
          <>
            <a className={LINK} href={base}>
              All inspections
            </a>
            <Head inspection={inspection} />
            {withheld ? (
              <p>
                This inspection is about the work of one person. Your role does
                not show its place, or what others wrote and took pictures of.
                Your own answers are shown in full.
              </p>
            ) : null}
            {status === "finished" ? <Outcome inspection={inspection} /> : null}
            {status === "paused" ? <Paused api={api} may={may.write} /> : null}
            {filling ? (
              <Sheet inspection={inspection} org={org} viewer={viewer} />
            ) : (
              <Points inspection={inspection} org={org} viewer={viewer} />
            )}
            {status !== "finished" && (filling || may.finish) ? (
              <a
                className={BUTTON}
                href={`${base}/${encodeURIComponent(id)}/finish`}
              >
                Look it over and finish
              </a>
            ) : null}
            {filling ? <Pause api={api} paused={false} /> : null}
            <Findings findings={inspection.findings} />
            {status === "finished" ? (
              <Corrected api={api} inspection={inspection} may={may.correct} />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
