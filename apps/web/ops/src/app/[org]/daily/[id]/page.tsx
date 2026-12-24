import type { OpsLogReportPublic } from "@barrelsgd/api-client";
import { CircleCheck, CirclePlay, Download, Pencil } from "lucide-react";
import type { Metadata } from "next";
import { OwnParts, ReportParts } from "@/components/report-content";
import { LINK, ReportFrame } from "@/components/report-frame";
import { airportName, longDay, when } from "@/lib/report-format";
import { loadReport } from "@/lib/reports";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Daily report" };

const DIGITS = /^[1-9]\d{0,4}$/u;
const WARN = "border-destructive rounded-md border px-4 py-3";

function Status({ report }: { report: OpsLogReportPublic }) {
  const { content, latest, version } = report;
  if (!(version && content)) {
    return (
      <p className="flex items-center gap-2 font-semibold">
        <CirclePlay aria-hidden="true" className="size-5" />
        Started, not sent. There is nothing to read yet.
      </p>
    );
  }
  const old = latest !== null && latest.number !== version.number;
  return (
    <>
      <p className="flex items-start gap-2">
        <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        <span>
          Sent {when(version.submitted_at)} by{" "}
          {version.submitted_by_name ?? "unknown"}, version {version.number}.
          {version.reason ? ` Why it changed: ${version.reason}` : ""}
        </span>
      </p>
      {old ? (
        <p className={WARN}>
          This is an earlier version. Version {latest.number} replaced it.
        </p>
      ) : null}
      {content.whole_day ? null : (
        <p className={WARN}>
          Sent before the day was over. It covers the day until{" "}
          {when(content.covers_until)}.
        </p>
      )}
      {report.entries_since > 0 && !old ? (
        <p className={WARN}>
          {report.entries_since === 1
            ? "1 log entry of this day was written or changed after it was sent."
            : `${report.entries_since} log entries of this day were written or changed after it was sent.`}{" "}
          A new version takes them in.
        </p>
      ) : null}
    </>
  );
}

function Versions({
  page,
  report,
}: {
  page: string;
  report: OpsLogReportPublic;
}) {
  if (report.versions.length < 2) return null;
  return (
    <section aria-label="Versions" className="space-y-1 border-t pt-4">
      <h2 className="text-lg font-semibold">Versions</h2>
      <ol className="divide-y">
        {report.versions.map((v) => (
          <li key={v.number}>
            <a
              aria-current={
                v.number === report.version?.number ? "page" : undefined
              }
              className="hover:bg-muted block px-2 py-3 aria-[current=page]:font-semibold"
              href={`${page}?version=${v.number}`}
            >
              Version {v.number}, {when(v.submitted_at)},{" "}
              {v.submitted_by_name ?? "unknown"}
              {v.reason ? `: ${v.reason}` : ""}
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default async function DailyReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; id: string }>;
  searchParams: Promise<{ version?: string }>;
}) {
  const { org, id } = await params;
  const { version: asked } = await searchParams;
  const version = asked && DIGITS.test(asked) ? Number(asked) : undefined;
  const base = `/${encodeURIComponent(org)}`;
  const page = `${base}/daily/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadReport(token, org, id, version)}
      org={org}
      path={`/${org}/daily/${id}`}
      title="daily report"
      what="The daily reports"
      words={{ "report-save": { ok: "The report is sent." } }}
    >
      {(report) => (
        <article className="max-w-3xl space-y-6">
          <header className="space-y-3">
            <h1 className="text-2xl font-semibold">{longDay(report.day)}</h1>
            {report.airport ? <p>{airportName(report.airport)}</p> : null}
            <Status report={report} />
            <div className="flex flex-wrap gap-2">
              {report.version ? (
                <a
                  className={LINK}
                  download
                  href={`/api/org${page}/pdf?version=${report.version.number}`}
                >
                  <Download aria-hidden="true" className="size-4" />
                  Download PDF
                </a>
              ) : null}
              <a className={LINK} href={`${page}/edit`}>
                <Pencil aria-hidden="true" className="size-4" />
                {report.version ? "Make a new version" : "Complete the report"}
              </a>
              <a className={LINK} href={`${base}/daily`}>
                All reports
              </a>
            </div>
          </header>
          {report.content ? (
            <>
              <OwnParts content={report.content} />
              <ReportParts base={base} content={report.content} />
            </>
          ) : null}
          <Versions page={page} report={report} />
        </article>
      )}
    </ReportFrame>
  );
}
