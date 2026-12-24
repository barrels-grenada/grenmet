import type { InspectionDetail } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { Answered, Findings, Outcome } from "@/components/inspections/record";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadInspection } from "@/lib/inspections/data";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

// No name of a place or a person in the browser's title.
export const metadata: Metadata = { title: "Inspection" };

function Points({ inspection }: { inspection: InspectionDetail }) {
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
                <Answered answer={answer} criterion={criterion} />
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
    >
      {(inspection) => {
        const finished = inspection.status === "finished";
        const points = inspection.sections.flatMap((s) => s.criteria).length;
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
                {inspection.due_at ? `, due ${when(inspection.due_at)}` : ""}
              </p>
            </header>
            {finished ? (
              <Outcome inspection={inspection} />
            ) : (
              <p>
                {inspection.answers.length} of {points} points answered.
              </p>
            )}
            <Points inspection={inspection} />
            <Findings findings={inspection.findings} />
          </>
        );
      }}
    </ReportFrame>
  );
}
