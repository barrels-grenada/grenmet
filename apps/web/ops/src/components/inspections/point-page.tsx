import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { PointFields } from "@/components/inspections/point-fields";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { findPoint, pointPrint, print } from "@/lib/inspections/drafts";
import { loadChecklist, sectionsOf } from "@/lib/inspections/setup";
import { isDrafted } from "@/lib/inspections/setup-words";

function Remove({
  action,
  point,
  seen,
}: {
  action: string;
  point: string;
  seen: string;
}) {
  return (
    <details>
      <summary className={`${LINK} cursor-pointer`}>Remove this point</summary>
      <KeptForm
        action={action}
        className="bg-card mt-3 space-y-4 rounded-md border p-4"
        once={randomUUID()}
      >
        <input name="key" type="hidden" value={point} />
        <input name="seen" type="hidden" value={seen} />
        <p>
          The next version does not have it. Finished rounds keep it, with their
          answers.
        </p>
        <button className={LINK} type="submit">
          Remove it
        </button>
      </KeptForm>
    </details>
  );
}

/** The page of one point of a checklist, or of a new one. */
export function PointPage({
  id,
  org,
  point: key,
}: {
  id: string;
  org: string;
  point?: string;
}) {
  const base = `/${encodeURIComponent(org)}/inspections/checklists/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadChecklist(token, org, id)}
      org={org}
      part="Inspections"
      path={`/${org}/inspections/checklists/${id}/points${key ? `/${key}` : ""}`}
      title="checklist"
      what="The checklist"
    >
      {({ checklist, may }) => {
        const sections = sectionsOf(checklist);
        const found = key === undefined ? null : findPoint(sections, key);
        if (key !== undefined && !found) notFound();
        const seen = found
          ? pointPrint(found.point, found.section.key)
          : undefined;
        return (
          <>
            <a className={`${LINK} max-w-full min-w-0`} href={base}>
              Back to {checklist.name}
            </a>
            <h1 className="text-2xl font-semibold break-words">
              {found ? found.point.label : "Add a point"}
            </h1>
            {may.write ? (
              <KeptForm
                action={`/api/org${base}/point`}
                className="@container space-y-4"
                once={randomUUID()}
              >
                {found ? (
                  <>
                    <input name="key" type="hidden" value={found.point.key} />
                    <input name="seen" type="hidden" value={seen} />
                  </>
                ) : null}
                <PointFields
                  drafted={isDrafted(checklist)}
                  parts={sections.map((s) => ({ key: s.key, title: s.title }))}
                  point={found?.point}
                  section={found?.section.key}
                />
                <button className={BUTTON} type="submit">
                  Save the point
                </button>
              </KeptForm>
            ) : (
              <p>Changing checklists is not part of your role.</p>
            )}
            {may.write && found ? (
              <Remove
                action={`/api/org${base}/remove`}
                point={found.point.key}
                seen={print(found.point)}
              />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
