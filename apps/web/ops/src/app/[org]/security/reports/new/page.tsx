import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadNewReport } from "@/lib/guarding/data";
import { airportQuery } from "@/lib/guarding/pages";
import { KIND_WORDS } from "@/lib/guarding/words";
import { toLocalInput } from "@/lib/log-day";
import { AIRPORT_CODES, airportName } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "New security report" };

// HTML counts UTF-16 units. The handler counts the 5,000 Unicode code points.
const TEXT_UNITS = 2 * 5000;

const codesWith = (airport: string | null) => [
  ...new Set([...AIRPORT_CODES, ...(airport ? [airport] : [])]),
];

export default async function NewReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ airport?: string }>;
}) {
  const { org } = await params;
  const selected = (await searchParams).airport;
  const query = airportQuery(selected);
  const base = `/${encodeURIComponent(org)}/security`;
  return (
    <ReportFrame
      load={(token) => loadNewReport(token, org)}
      org={org}
      part="Security shifts"
      path={`/${org}/security/reports/new${query}`}
      title="new security report"
      what="Security reports"
    >
      {({ airport }) => (
        <>
          <a className={LINK} href={`${base}/reports`}>
            Security reports
          </a>
          <h1 className="text-2xl font-semibold">Write a security report</h1>
          <p className="max-w-xl">
            You, the supervisors of that airport and the security manager can
            read it. In an emergency call first and write afterwards.
          </p>
          <KeptForm
            action={`/api/org${base}/register/report${query || airportQuery(airport)}`}
            className="max-w-xl space-y-4"
            comesBack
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
            <label className="block">
              Airport
              <select
                className={FIELD}
                data-draft-start=""
                defaultValue={query ? selected : (airport ?? "")}
                name="airport"
                required
              >
                <option value="">Choose…</option>
                {codesWith(airport).map((code) => (
                  <option key={code} value={code}>
                    {airportName(code)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              When it happened
              <input
                className={FIELD}
                data-draft-start=""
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
              What happened (up to 5,000 characters)
              <textarea
                className={FIELD}
                maxLength={TEXT_UNITS}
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
              What you did (if anything, up to 5,000 characters)
              <textarea
                className={FIELD}
                maxLength={TEXT_UNITS}
                name="action_taken"
                rows={3}
              />
            </label>
            <button className={BUTTON} type="submit">
              Send the report
            </button>
          </KeptForm>
        </>
      )}
    </ReportFrame>
  );
}
