import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadReport, pageFrom } from "@/lib/guarding/data";
import { KIND_WORDS, nameOf } from "@/lib/guarding/words";
import { airportName, when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

// Nothing about the report in the browser's title.
export const metadata: Metadata = { title: "Security report" };

type Data = Extract<
  Awaited<ReturnType<typeof loadReport>>,
  { kind: "ok" }
>["data"];
type Report = Data["report"];

function Facts({ report }: Readonly<{ report: Report }>) {
  const facts: [string, string | null][] = [
    ["Happened", when(report.happened_at)],
    ["Airport", airportName(report.airport)],
    ["Where", report.place],
    ["Written by", nameOf(report.reported_by)],
    ["Written", when(report.created_at)],
    ["What happened", report.text],
    ["What was done", report.action_taken],
  ];
  return (
    <dl className="grid max-w-2xl gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
      {facts.map(([label, value]) =>
        value ? (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="wrap-anywhere whitespace-pre-wrap">{value}</dd>
          </div>
        ) : null
      )}
    </dl>
  );
}

function Closed({ report }: Readonly<{ report: Report }>) {
  if (!report.closed_at) return <p>This report is open.</p>;
  return (
    <section aria-labelledby="closed" className="space-y-2">
      <h2 className="text-lg font-semibold" id="closed">
        How it ended
      </h2>
      <p className="break-words whitespace-pre-wrap">{report.outcome}</p>
      <p className="break-words">
        Closed by {nameOf(report.closed_by)} on {when(report.closed_at)}.
        {report.closed_alone
          ? ` The same person wrote and closed it: ${report.closed_alone}`
          : ""}
      </p>
    </section>
  );
}

function Notes({
  action,
  mayWrite,
  report,
}: Readonly<{ action: string; mayWrite: boolean; report: Report }>) {
  return (
    <section aria-labelledby="notes" className="space-y-3">
      <h2 className="text-lg font-semibold" id="notes">
        Notes
      </h2>
      {report.notes.length === 0 ? <p>No notes yet.</p> : null}
      <ul className="divide-y">
        {report.notes.map((note) => (
          <li className="py-3" key={note.id}>
            <p className="text-muted-foreground break-words">
              {nameOf(note.author)}, {when(note.created_at)}
            </p>
            <p className="break-words whitespace-pre-wrap">{note.text}</p>
          </li>
        ))}
      </ul>
      {mayWrite ? (
        <Fold title="Add a note">
          <KeptForm
            action={action}
            className={CARD}
            comesBack
            once={randomUUID()}
          >
            <label className="block">
              Note
              <textarea
                className={FIELD}
                maxLength={5000}
                name="text"
                required
                rows={4}
              />
            </label>
            <button className={BUTTON} type="submit">
              Add the note
            </button>
          </KeptForm>
        </Fold>
      ) : null}
    </section>
  );
}

function Incident({
  action,
  incidents,
  org,
  report,
}: Readonly<{
  action: string;
  incidents: Data["incidents"];
  org: string;
  report: Report;
}>) {
  if (report.incident_id) {
    return (
      <p>
        <a
          className={LINK}
          href={`/${encodeURIComponent(org)}/incidents/${encodeURIComponent(report.incident_id)}`}
        >
          Airport incident: {report.incident_title}
        </a>
      </p>
    );
  }
  if (incidents === null) {
    return (
      <p>The airport incidents could not be read. Load this page again.</p>
    );
  }
  if (!incidents?.count) return null;
  const { count, page, total_pages: pages, data } = incidents;
  return (
    <details id="incidents" open={pages > 1 || page > 1}>
      <summary className={LINK}>Link it to an airport incident</summary>
      {pages > 1 || page > 1 ? (
        <nav
          aria-label="Open incident pages"
          className="flex flex-wrap items-center gap-2"
        >
          <span>
            Page {page} of {pages} ({count} open incidents)
          </span>
          {page > 1 ? (
            <a className={LINK} href={`?page=${page - 1}#incidents`}>
              Newer incidents
            </a>
          ) : null}
          {page < pages ? (
            <a className={LINK} href={`?page=${page + 1}#incidents`}>
              Older incidents
            </a>
          ) : null}
        </nav>
      ) : null}
      {data.length > 0 ? (
        <KeptForm action={action} className={CARD} comesBack>
          <label className="block">
            Open incidents
            <select
              className={FIELD}
              defaultValue=""
              name="incident_id"
              required
            >
              <option value="">Choose…</option>
              {data.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
            <span className="text-muted-foreground">
              People who read the incident do not see this report. A link cannot
              be changed later.
            </span>
          </label>
          <button className={BUTTON} type="submit">
            Link the incident
          </button>
        </KeptForm>
      ) : (
        <p>No open incidents on this page.</p>
      )}
    </details>
  );
}

function Close({ action, own }: Readonly<{ action: string; own: boolean }>) {
  return (
    <Fold title="Close this report">
      <KeptForm action={action} className={CARD} comesBack>
        <label className="block">
          How it ended
          <textarea
            className={FIELD}
            maxLength={5000}
            name="outcome"
            required
            rows={4}
          />
          <span className="text-muted-foreground">
            A closed report cannot be opened again. Notes can still be added.
          </span>
        </label>
        {own ? (
          <label className="block">
            You wrote this report yourself. Why nobody else can close it
            <textarea
              className={FIELD}
              maxLength={500}
              name="alone_reason"
              required
              rows={2}
            />
            <span className="text-muted-foreground">
              Better let somebody else close it. The reason stays on the record.
            </span>
          </label>
        ) : null}
        <button className={BUTTON} type="submit">
          Close the report
        </button>
      </KeptForm>
    </Fold>
  );
}

export default async function ReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; org: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const { id, org } = await params;
  const page = pageFrom((await searchParams).page);
  const base = `/${encodeURIComponent(org)}/security/reports`;
  const api = `/api/org${base}/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadReport(token, org, id, page)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/reports/${id}`}
      title="security report"
      what="Security reports"
    >
      {({ can, incidents, report, userId }) => (
        <>
          <a className={LINK} href={base}>
            Security reports
          </a>
          <h1 className="text-2xl font-semibold break-words">
            {report.reference}: {KIND_WORDS[report.kind]}
          </h1>
          <Facts report={report} />
          <Closed report={report} />
          <Incident
            action={`${api}/incident`}
            incidents={incidents}
            org={org}
            report={report}
          />
          <Notes
            action={`${api}/note`}
            mayWrite={can.has("guarding.reports.write")}
            report={report}
          />
          {!report.closed_at &&
          report.in_charge &&
          can.has("guarding.reports.close") ? (
            <Close
              action={`${api}/close`}
              own={report.reported_by.user_id === userId}
            />
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
