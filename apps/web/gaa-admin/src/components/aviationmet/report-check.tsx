import type { TafReportCheck } from "@barrelsgd/api-client";
import { formatDesk } from "@/lib/aviationmet/warnings";

const ELEMENT = {
  cloud: "Cloud",
  visibility: "Visibility",
  weather: "Weather",
  wind: "Wind",
} as const;

/** The TAF in force against the newest METAR or SPECI. Advice for the forecaster. */
export function ReportCheck({ check }: { check: TafReportCheck }) {
  if (check.report === null) {
    return (
      <p className="text-sm">
        No METAR or SPECI of the last 90 minutes to compare this TAF with.
      </p>
    );
  }
  const { differences } = check;
  return (
    <div className="space-y-2">
      <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
        {check.report}
      </pre>
      {differences.length === 0 ? (
        <p className="text-sm">The TAF agrees with this report.</p>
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
    </div>
  );
}

/** One line for the list; nothing when the TAF agrees or is not in force. */
export function ReportCheckLine({ check }: { check: TafReportCheck | null }) {
  if (!check?.observed_at || check.differences.length === 0) return null;
  const names = check.differences.map((item) =>
    ELEMENT[item.element].toLowerCase()
  );
  return (
    <span className="block text-xs font-medium">
      Differs from the report of {formatDesk(check.observed_at)}:{" "}
      {names.join(", ")}
    </span>
  );
}
