import { randomUUID } from "node:crypto";
import type { TemplatePublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadChecklists, NAME_TAKEN } from "@/lib/inspections/setup";
import { STARTERS } from "@/lib/inspections/starters";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Checklists" };

const FORM = "bg-card mt-3 space-y-4 rounded-md border p-4";

function standing({ has_draft, published_version }: TemplatePublic): string {
  if (published_version === null) return "Draft, not in use yet";
  return `In use, version ${published_version}${has_draft ? ". A new version is being prepared" : ""}`;
}

function Checklists({
  base,
  checklists,
}: {
  base: string;
  checklists: TemplatePublic[];
}) {
  return (
    <ul className="divide-y">
      {checklists.map((checklist) => (
        <li className="space-y-1 py-4" key={checklist.id}>
          <a
            className="inline-flex min-h-12 max-w-full min-w-0 items-center text-lg font-semibold underline underline-offset-2"
            href={`${base}/${encodeURIComponent(checklist.id)}`}
          >
            {checklist.name}
          </a>
          <p>{standing(checklist)}</p>
        </li>
      ))}
    </ul>
  );
}

function FromDraft({ api }: { api: string }) {
  return (
    <KeptForm action={api} className={FORM} comesBack once={randomUUID()}>
      <p>
        These drafts are written in our own words on subjects of ICAO Annex 14.
        Nobody has compared them with ICAO Doc 9137, and nobody has approved
        them. The airport must do both, and decide every level, before it
        publishes one.
      </p>
      <label className="block">
        Draft to start from
        <select className={FIELD} name="starter" required>
          <option value="">Choose…</option>
          {Object.entries(STARTERS).map(([key, { name }]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <button className={BUTTON} type="submit">
        Make the draft
      </button>
    </KeptForm>
  );
}

function OwnChecklist({ api }: { api: string }) {
  return (
    <details>
      <summary className={`${LINK} cursor-pointer`}>
        Start with an empty checklist
      </summary>
      <KeptForm action={api} className={FORM} comesBack once={randomUUID()}>
        <input name="starter" type="hidden" value="own" />
        <label className="block">
          Name of the checklist
          <input className={FIELD} maxLength={120} name="name" required />
        </label>
        <label className="block">
          Its first part, for example a place
          <input className={FIELD} maxLength={200} name="part" required />
        </label>
        <label className="block">
          The first point: what is checked
          <input className={FIELD} maxLength={200} name="label" required />
        </label>
        <button className={BUTTON} type="submit">
          Make the checklist
        </button>
      </KeptForm>
    </details>
  );
}

export default async function ChecklistsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/inspections`;
  const api = `/api/org/${encodeURIComponent(org)}/inspections/checklists`;
  return (
    <ReportFrame
      load={(token) => loadChecklists(token, org)}
      org={org}
      part="Inspections"
      path={`/${org}/inspections/checklists`}
      title="checklists"
      what="The checklists"
      words={{ "checklist-new": { conflict: NAME_TAKEN } }}
    >
      {({ checklists, may }) => (
        <>
          <a className={LINK} href={base}>
            All inspections
          </a>
          <h1 className="text-2xl font-semibold">Checklists</h1>
          {checklists.length === 0 ? (
            <p>There is no checklist yet.</p>
          ) : (
            <Checklists base={`${base}/checklists`} checklists={checklists} />
          )}
          {may.write ? (
            <section aria-labelledby="new" className="space-y-4">
              <h2 className="text-lg font-semibold" id="new">
                Make a checklist
              </h2>
              <FromDraft api={api} />
              <OwnChecklist api={api} />
            </section>
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
