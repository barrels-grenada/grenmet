import type { OpsLogReportList } from "@barrelsgd/api-client";
import { CircleCheck, CirclePlay } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { airportName, dayToReport, longDay, when } from "@/lib/report-format";
import { loadReports, REPORTS_ON_PAGE } from "@/lib/reports";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Daily reports" };

const DIGITS = /^\d{1,4}$/u;

function StartForm({ list, org }: { list: OpsLogReportList; org: string }) {
  const sentFor = (day: string) =>
    list.data.filter(
      (r) => r.day === day && r.latest && list.airports.includes(r.airport)
    ).length;
  const offered = dayToReport(
    list.today,
    new Date().toISOString(),
    // With two airports a day is only done when both reports are sent. No day
    // waits for a past airport, and its report does not stand in for another.
    (day) => sentFor(day) >= list.airports.length
  );
  const airports = [...list.airports, ...list.past_airports];
  return (
    <KeptForm
      action={`/api/org/${encodeURIComponent(org)}/daily`}
      className="bg-card space-y-4 rounded-md border p-4"
      comesBack
    >
      <h2 className="text-lg font-semibold">Prepare a report</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          Day
          <input
            className={FIELD}
            data-draft-start=""
            defaultValue={offered}
            max={list.today}
            min="2000-01-01"
            name="day"
            required
            type="date"
          />
        </label>
        {airports.length > 1 ? (
          <label className="block">
            Airport
            <select className={FIELD} data-draft-start="" name="airport">
              {airports.map((code) => (
                <option key={code ?? ""} value={code ?? ""}>
                  {airportName(code)}
                  {list.past_airports.includes(code) ? ", earlier days" : ""}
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
      </div>
      {offered === list.today ? null : (
        <p>It is just after midnight, so this is the day that ended.</p>
      )}
      <button className={BUTTON} type="submit">
        Open the report
      </button>
      <p className="text-muted-foreground text-sm">
        If a colleague already started it, you open the same one. When one of
        you saves, the other reads it again before saving.
      </p>
    </KeptForm>
  );
}

export default async function DailyReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ skip?: string }>;
}) {
  const { org } = await params;
  const { skip: asked } = await searchParams;
  const skip = asked && DIGITS.test(asked) ? Number(asked) : 0;
  const base = `/${encodeURIComponent(org)}`;
  return (
    <ReportFrame
      load={(token) => loadReports(token, org, skip)}
      org={org}
      path={`/${org}/daily`}
      title="daily reports"
      what="The daily reports"
    >
      {(list) => (
        <>
          <h1 className="text-2xl font-semibold">Daily reports</h1>
          <StartForm list={list} org={org} />
          {list.data.length === 0 ? (
            <p className="text-muted-foreground">
              No report yet. The first one opens with what the log, the
              handovers and the actions hold for that day.
            </p>
          ) : (
            <ul className="divide-y border-y">
              {list.data.map((report) => (
                <li key={report.id}>
                  <a
                    className="hover:bg-muted flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-2 py-3"
                    href={`${base}/daily/${encodeURIComponent(report.id)}`}
                  >
                    <span>
                      <span className="block font-semibold">
                        {longDay(report.day)}
                      </span>
                      {report.airport ? (
                        <span className="text-muted-foreground text-sm">
                          {airportName(report.airport)}
                        </span>
                      ) : null}
                    </span>
                    {report.latest ? (
                      <span className="inline-flex items-center gap-2 text-sm">
                        <CircleCheck aria-hidden="true" className="size-4" />
                        Sent {when(report.latest.submitted_at)}, version{" "}
                        {report.latest.number}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-2 text-sm font-semibold">
                        <CirclePlay aria-hidden="true" className="size-4" />
                        Started, not sent
                      </span>
                    )}
                  </a>
                </li>
              ))}
            </ul>
          )}
          <nav aria-label="More reports" className="flex gap-2">
            {skip > 0 ? (
              <a
                className={LINK}
                href={`?skip=${Math.max(0, skip - REPORTS_ON_PAGE)}`}
              >
                Later days
              </a>
            ) : null}
            {list.has_more ? (
              <a className={LINK} href={`?skip=${skip + REPORTS_ON_PAGE}`}>
                Earlier days
              </a>
            ) : null}
          </nav>
        </>
      )}
    </ReportFrame>
  );
}
