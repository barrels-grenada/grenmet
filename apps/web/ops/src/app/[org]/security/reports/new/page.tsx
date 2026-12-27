import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadNewReport } from "@/lib/guarding/data";
import { KIND_WORDS } from "@/lib/guarding/words";
import { toLocalInput } from "@/lib/log-day";
import { airportName } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "New security report" };

export default async function NewReportPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/security`;
  return (
    <ReportFrame
      load={(token) => loadNewReport(token, org)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/reports/new`}
      title="new security report"
      what="Security reports"
    >
      {({ airport, airports }) => (
        <>
          <a className={LINK} href={`${base}/reports`}>
            Security reports
          </a>
          <h1 className="text-2xl font-semibold">Write a security report</h1>
          <p className="max-w-xl">
            You, the supervisors and the security manager can read it. In an
            emergency call first and write afterwards.
          </p>
          {airports.length === 0 ? (
            <p>
              No posts or patrols are set up yet, so no airport can be chosen.
              The security manager adds them.
            </p>
          ) : (
            <KeptForm
              action={`/api/org${base}/register/report`}
              className="max-w-xl space-y-4"
              once={randomUUID()}
            >
              <label className="block">
                What it is about
                <select className={FIELD} defaultValue="" name="kind" required>
                  <option value="">Choose…</option>
                  {Object.entries(KIND_WORDS).map(([kind, words]) => (
                    <option key={kind} value={kind}>
                      {words}
                    </option>
                  ))}
                </select>
              </label>
              {airports.length === 1 ? (
                <input name="airport" type="hidden" value={airports[0]} />
              ) : (
                <label className="block">
                  Airport
                  <select
                    className={FIELD}
                    defaultValue={airport ?? ""}
                    name="airport"
                    required
                  >
                    {airports.map((code) => (
                      <option key={code} value={code}>
                        {airportName(code)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block">
                When it happened
                <input
                  className={FIELD}
                  defaultValue={toLocalInput(new Date())}
                  name="happened_at"
                  required
                  type="datetime-local"
                />
                <span className="text-muted-foreground">Grenada time.</span>
              </label>
              <label className="block">
                Where
                <input
                  autoComplete="off"
                  className={FIELD}
                  maxLength={120}
                  name="place"
                  required
                />
              </label>
              <label className="block">
                What happened
                <textarea
                  className={FIELD}
                  maxLength={5000}
                  name="text"
                  required
                  rows={6}
                />
                <span className="text-muted-foreground">
                  Write what you saw and heard. It cannot be changed after you
                  send it, only added to.
                </span>
              </label>
              <label className="block">
                What you did (if anything)
                <textarea
                  className={FIELD}
                  maxLength={5000}
                  name="action_taken"
                  rows={3}
                />
              </label>
              <button className={BUTTON} type="submit">
                Send the report
              </button>
            </KeptForm>
          )}
        </>
      )}
    </ReportFrame>
  );
}
