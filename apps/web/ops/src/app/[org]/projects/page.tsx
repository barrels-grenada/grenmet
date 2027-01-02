import { randomUUID } from "node:crypto";
import type { OpsLogProjectPublic } from "@barrelsgd/api-client";
import type { LucideIcon } from "lucide-react";
import { CircleCheck, CircleDot, Clock, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { NotReported } from "@/components/report-content";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { WriterField } from "@/components/writer";
import { airportName, shortDay } from "@/lib/report-format";
import { loadProjects, REPORT_CONFLICTS } from "@/lib/reports";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Projects" };

type Note = NonNullable<OpsLogProjectPublic["latest"]>;

const STATES: Record<Note["state"], { icon: LucideIcon; words: string }> = {
  on_track: { icon: CircleDot, words: "On track" },
  at_risk: { icon: TriangleAlert, words: "At risk" },
  delayed: { icon: Clock, words: "Delayed" },
  finished: { icon: CircleCheck, words: "Finished" },
};

function LatestNote({ note }: { note: Note }) {
  const { icon: Icon, words } = STATES[note.state];
  return (
    <div className="space-y-1">
      <p className="flex flex-wrap items-center gap-x-4">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Icon aria-hidden="true" className="size-4" />
          {words}
        </span>
        <span>{note.percent}% done</span>
        <span className="text-muted-foreground">
          Week of {shortDay(note.week_of)}
        </span>
      </p>
      <p className="break-words whitespace-pre-wrap">Next: {note.next_step}</p>
      {note.risk ? (
        <p className="break-words whitespace-pre-wrap">Risk: {note.risk}</p>
      ) : null}
    </div>
  );
}

function NoteForm({
  api,
  project,
}: {
  api: string;
  project: OpsLogProjectPublic;
}) {
  const { latest } = project;
  return (
    <details>
      <summary className="hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4">
        Note of this week<span className="sr-only">: {project.name}</span>
      </summary>
      <KeptForm
        action={api}
        className="mt-3 space-y-4"
        comesBack
        once={randomUUID()}
      >
        <input name="change" type="hidden" value="note" />
        <input name="latest" type="hidden" value={latest?.id ?? ""} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            How does it stand?
            <select
              className={FIELD}
              defaultValue={latest?.state ?? "on_track"}
              name="state"
            >
              {Object.entries(STATES).map(([state, { words }]) => (
                <option key={state} value={state}>
                  {words}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Percent done
            <input
              className={FIELD}
              defaultValue={latest?.percent ?? ""}
              inputMode="numeric"
              max={100}
              min={0}
              name="percent"
              required
              type="number"
            />
          </label>
        </div>
        <label className="block">
          Next step
          <input
            className={FIELD}
            defaultValue={latest?.next_step ?? ""}
            maxLength={500}
            name="next_step"
            required
          />
        </label>
        <label className="block">
          Risk, if there is one
          <input
            className={FIELD}
            defaultValue={latest?.risk ?? ""}
            maxLength={500}
            name="risk"
          />
        </label>
        <button className={BUTTON} type="submit">
          Save the note
        </button>
      </KeptForm>
    </details>
  );
}

function NewProject({
  airports,
  org,
}: {
  airports: (string | null)[];
  org: string;
}) {
  return (
    <KeptForm
      action={`/api/org/${encodeURIComponent(org)}/projects`}
      className="bg-card space-y-4 rounded-md border p-4"
      comesBack
      once={randomUUID()}
    >
      <h2 className="text-lg font-semibold">Add a project</h2>
      <label className="block">
        Name
        <input className={FIELD} maxLength={120} name="name" required />
      </label>
      {airports.length > 1 ? (
        <label className="block">
          In the report of
          <select className={FIELD} data-draft-start="" name="airport">
            {airports.map((code) => (
              <option key={code ?? ""} value={code ?? ""}>
                {airportName(code)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input
          aria-label="Airport"
          data-draft-start={airportName(airports.at(0))}
          name="airport"
          type="hidden"
          value={airports.at(0) ?? ""}
        />
      )}
      <button className={LINK} type="submit">
        Add the project
      </button>
    </KeptForm>
  );
}

export default async function ProjectsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  return (
    <ReportFrame
      load={(token) => loadProjects(token, org)}
      org={org}
      path={`/${org}/projects`}
      title="projects"
      what="The projects"
      words={{
        "project-new": { conflict: REPORT_CONFLICTS.project },
        "project-change": { conflict: REPORT_CONFLICTS.project },
      }}
    >
      {({ airports, projects }) => (
        <>
          <header>
            <h1 className="text-2xl font-semibold">Projects</h1>
            <p className="text-muted-foreground">
              One short note a week. The daily report shows the newest.
            </p>
          </header>
          {projects.length === 0 ? (
            <p className="text-muted-foreground">No project is in the list.</p>
          ) : (
            <ul className="divide-y border-y">
              {projects.map((project) => {
                const api = `/api/org/${encodeURIComponent(org)}/projects/${encodeURIComponent(project.id)}/change`;
                return (
                  <li className="space-y-3 py-5" key={project.id}>
                    <h2 className="text-lg font-semibold break-words">
                      {project.name}
                    </h2>
                    {project.airport ? (
                      <p className="text-muted-foreground">
                        {airportName(project.airport)}
                      </p>
                    ) : null}
                    {project.latest ? (
                      <LatestNote note={project.latest} />
                    ) : (
                      <NotReported />
                    )}
                    <div className="flex flex-wrap items-start gap-2">
                      <NoteForm api={api} project={project} />
                      <form action={api} autoComplete="off" method="post">
                        <WriterField />
                        <input name="change" type="hidden" value="archive" />
                        <button className={LINK} type="submit">
                          Take out of the report
                          <span className="sr-only">: {project.name}</span>
                        </button>
                      </form>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <NewProject airports={airports} org={org} />
        </>
      )}
    </ReportFrame>
  );
}
