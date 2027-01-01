import type { Metadata } from "next";
import { AirportChoice } from "@/components/airport-choice";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { airportChoices, loadLogAirports, REPORTED } from "@/lib/log-airports";
import { airportName } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Airports of the logs" };

export default async function LogAirportsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}`;
  return (
    <ReportFrame
      load={(token) => loadLogAirports(token, org)}
      org={org}
      path={`/${org}/log/airports`}
      title="airports of the logs"
      what="The logs"
      words={{ "log-airport": { conflict: REPORTED } }}
    >
      {({ logs, mayChange }) => (
        <>
          <a className={LINK} href={`${base}/log`}>
            Back to the ops log
          </a>
          <header className="max-w-prose space-y-2">
            <h1 className="text-2xl font-semibold">Airports of the logs</h1>
            <p className="text-muted-foreground">
              A log stands in the daily report of its airport. Set the airport
              before the first daily report is sent.
            </p>
            {mayChange ? null : (
              <p>
                Your role can read this but not change it. A log supervisor or
                an administrator can.
              </p>
            )}
          </header>
          {logs.length === 0 ? (
            <p className="text-muted-foreground">
              There is no ops log yet.{" "}
              {mayChange
                ? "Start one on the ops log page."
                : "Ask an administrator."}
            </p>
          ) : (
            <ul className="divide-y border-y">
              {logs.map((log) => (
                <li className="space-y-3 py-5" key={log.id}>
                  <h2 className="text-lg font-semibold break-words">
                    {log.name}
                  </h2>
                  {mayChange ? (
                    <KeptForm
                      action={`/api/org/${encodeURIComponent(org)}/log/${encodeURIComponent(log.id)}/airport`}
                      className="max-w-xl space-y-3"
                    >
                      <input
                        name="seen"
                        type="hidden"
                        value={log.airport ?? ""}
                      />
                      <AirportChoice
                        choices={airportChoices(log.airport).map((code) => ({
                          code: code ?? "",
                          name: airportName(code),
                        }))}
                        className={FIELD}
                        current={log.airport ?? ""}
                        log={log.name}
                      />
                      <button className={BUTTON} type="submit">
                        Save<span className="sr-only"> for {log.name}</span>
                      </button>
                    </KeptForm>
                  ) : (
                    <p>{airportName(log.airport)}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </ReportFrame>
  );
}
