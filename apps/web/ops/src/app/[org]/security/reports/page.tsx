import type { Metadata } from "next";
import { Pager } from "@/components/guarding/pager";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { loadReports, pageFrom } from "@/lib/guarding/data";
import { KIND_WORDS, nameOf } from "@/lib/guarding/words";
import { airportName, when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Security reports" };

export default async function ReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ page?: string; show?: string }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const page = pageFrom(asked.page);
  const open = asked.show !== "closed";
  const base = `/${encodeURIComponent(org)}/security`;
  const choices = [
    { href: `${base}/reports?show=open`, now: open, text: "Open" },
    { href: `${base}/reports?show=closed`, now: !open, text: "Closed" },
  ];
  return (
    <ReportFrame
      load={(token) => loadReports(token, org, open, page)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/reports`}
      title="security reports"
      what="Security reports"
    >
      {({ can, reports }) => (
        <>
          <a className={LINK} href={base}>
            Security
          </a>
          <h1 className="text-2xl font-semibold">
            {can.has("guarding.reports.read")
              ? "Security reports"
              : "Your security reports"}
          </h1>
          {can.has("guarding.reports.write") ? (
            <a className={BUTTON} href={`${base}/reports/new`}>
              Write a report
            </a>
          ) : null}
          <nav aria-label="Which reports" className="flex flex-wrap gap-2">
            {choices.map(({ href, now, text }) => (
              <a
                aria-current={now ? "page" : undefined}
                className={`${LINK} aria-[current=page]:border-primary aria-[current=page]:font-semibold`}
                href={href}
                key={text}
              >
                {text}
              </a>
            ))}
          </nav>
          {reports.data.length === 0 ? (
            <p>
              {open ? "No report is open." : "No report is closed."}
              {can.has("guarding.reports.read")
                ? ""
                : " You see only the reports you wrote."}
            </p>
          ) : null}
          <ul className="divide-y">
            {reports.data.map((report) => (
              <li className="space-y-1 py-4" key={report.id}>
                <h2 className="font-semibold">
                  <a
                    className="inline-flex min-h-12 items-center underline underline-offset-2"
                    href={`${base}/reports/${encodeURIComponent(report.id)}`}
                  >
                    {report.reference}: {KIND_WORDS[report.kind]}
                  </a>
                </h2>
                <p className="break-words">
                  {when(report.happened_at)}, {report.place}.{" "}
                  {airportName(report.airport)}. Written by{" "}
                  {nameOf(report.reported_by)}.
                </p>
              </li>
            ))}
          </ul>
          <Pager
            count={reports.count}
            href={`${base}/reports?show=${open ? "open" : "closed"}`}
            page={page}
          />
        </>
      )}
    </ReportFrame>
  );
}
