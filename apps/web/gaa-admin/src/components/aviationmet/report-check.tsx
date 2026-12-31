import type { TafReportCheck } from "@barrelsgd/api-client";
import { formatDesk } from "@/lib/aviationmet/warnings";

const ELEMENT = {
  cloud: "Cloud",
  visibility: "Visibility",
  weather: "Weather",
  wind: "Wind",
} as const;

const ELEMENTS = Object.keys(ELEMENT).length;

function agreement({ not_compared }: TafReportCheck): string {
  if (not_compared.length === 0) return "The TAF agrees with this report.";
  return not_compared.length < ELEMENTS
    ? "What could be compared agrees."
    : "This report could not be compared with the TAF.";
}

/** The TAF in force against the newest METAR or SPECI. Advice for the forecaster. */
export function ReportCheck({ check }: { check: TafReportCheck }) {
  if (check.report === null) {
    return (
      <p className="text-sm">
        No METAR or SPECI of the last 90 minutes is available to compare this
        TAF with.
      </p>
    );
  }
  const { differences, not_compared: open } = check;
  return (
    <div className="space-y-2">
      <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
        {check.report}
      </pre>
      {differences.length === 0 ? (
        <p className="text-sm">{agreement(check)}</p>
      ) : (
        <>
          <ul
            aria-label="Differences from the latest report"
            className="border-border border-l-warning bg-card space-y-1 rounded-md border border-l-4 px-3 py-2 text-sm"
          >
            {differences.map((item) => (
              <li key={item.element}>
                <strong>{ELEMENT[item.element]}</strong>: forecast{" "}
                {item.forecast}, observed {item.observed}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            Each passes a limit at which ICAO amends a TAF. Amend it if you
            expect the difference to last.
          </p>
        </>
      )}
      {open.length > 0 && open.length < ELEMENTS ? (
        <p className="text-sm">
          Not compared:{" "}
          {open.map((name) => ELEMENT[name].toLowerCase()).join(", ")}. The
          report or the TAF does not say enough.
        </p>
      ) : null}
    </div>
  );
}

/** One line for the list; nothing when the TAF agrees or there is no report. */
export function ReportCheckLine({ check }: { check: TafReportCheck | null }) {
  if (!check?.observed_at) return null;
  const report = `the report of ${formatDesk(check.observed_at)}`;
  if (check.differences.length === 0) {
    return check.not_compared.length === 0 ? null : (
      <span className="text-muted-foreground block text-xs">
        Not fully compared with {report}
      </span>
    );
  }
  const names = check.differences.map((item) =>
    ELEMENT[item.element].toLowerCase()
  );
  return (
    <span className="block text-xs font-medium">
      Differs from {report}: {names.join(", ")}
    </span>
  );
}
