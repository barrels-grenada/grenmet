import type {
  AerodromeReportPublic,
  AerodromeWeatherPublic,
  PlainSummary,
} from "@barrelsgd/api-client";
import { Provenance } from "@/components/pages/provenance";

/** Shown with every summary, word for word (owner decision, 19 Dec 2026). */
export const SUMMARY_LABEL =
  "Plain-language summary written by AI from the official report. For flight planning use the official TAF/METAR.";

/** Stable keys for plain strings: the text and which time it has appeared. */
function keyed(items: string[]) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const nth = (seen.get(item) ?? 0) + 1;
    seen.set(item, nth);
    return { item, key: `${item}#${nth}` };
  });
}

const isCurrent = (report: AerodromeReportPublic | null, now: Date) =>
  report !== null && new Date(report.valid_until).getTime() > now.getTime();

/**
 * The AI summary card. Hidden when there is no summary, and also when either
 * official report has expired, whatever the API sent: a summary is never shown
 * for an expired report. It states what the reports say; the label above it
 * and the official reports below it are always present.
 */
export function AerodromeSummaryCard({
  metar,
  now = new Date(),
  summary,
  taf,
}: {
  metar: AerodromeReportPublic | null;
  now?: Date;
  summary: PlainSummary | null;
  taf: AerodromeReportPublic | null;
}) {
  if (!(summary && isCurrent(taf, now) && isCurrent(metar, now))) return null;
  return (
    <section
      aria-labelledby="aerodrome-summary-heading"
      className="rounded-gm-card border-gm-border bg-gm-surface mb-6 border p-4 lg:p-6"
    >
      <p className="text-body-sm text-gm-text-secondary leading-body-sm mb-2 font-semibold">
        {SUMMARY_LABEL}
      </p>
      <h2
        className="font-gm-display text-gm-heading text-heading-md leading-heading-md mb-3 font-bold text-balance"
        id="aerodrome-summary-heading"
      >
        {summary.headline}
      </h2>
      <div className="text-body-base leading-body-base text-gm-text-primary grid gap-3">
        <div>
          <h3 className="text-gm-heading font-semibold">Now</h3>
          <p>{summary.now}</p>
        </div>
        {summary.next_hours.length > 0 && (
          <div>
            <h3 className="text-gm-heading font-semibold">Coming up</h3>
            <ul className="list-disc pl-5">
              {keyed(summary.next_hours).map(({ item, key }) => (
                <li key={key}>{item}</li>
              ))}
            </ul>
          </div>
        )}
        {summary.hazards.length > 0 && (
          <div>
            <h3 className="text-gm-heading font-semibold">
              Hazards in the reports
            </h3>
            <ul className="list-disc pl-5">
              {keyed(summary.hazards).map(({ item, key }) => (
                <li key={key}>{item}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function OfficialReport({
  heading,
  kind,
  now,
  report,
}: {
  heading: string;
  kind: "metar" | "taf";
  now: Date;
  report: AerodromeReportPublic;
}) {
  return (
    <section className="mb-6">
      <h3 className="text-gm-heading text-body-lg leading-body-lg mb-2 font-semibold">
        {heading}
      </h3>
      <pre className="rounded-gm-card border-gm-border bg-gm-surface text-body-sm leading-body-sm overflow-x-auto border p-3 font-mono whitespace-pre-wrap">
        {report.text}
      </pre>
      {kind === "taf" ? (
        <Provenance
          kind="forecast"
          now={now}
          source="Grenada Meteorological Service, TAF for Maurice Bishop International (TGPY)"
          status="verified"
          time={report.reported_at}
          validTo={report.valid_until}
        />
      ) : (
        <Provenance
          kind="observation"
          now={now}
          source="Grenada Meteorological Service, METAR for Maurice Bishop International (TGPY)"
          status="provisional"
          time={report.reported_at}
        />
      )}
    </section>
  );
}

/**
 * The summary (when there is one) and always the official reports it was
 * written from. The caller shows its own notice when no report exists.
 */
export function AerodromeReports({
  now = new Date(),
  weather,
}: {
  now?: Date;
  weather: AerodromeWeatherPublic;
}) {
  return (
    <>
      <AerodromeSummaryCard
        metar={weather.metar}
        now={now}
        summary={weather.summary}
        taf={weather.taf}
      />
      {weather.metar && (
        <OfficialReport
          heading="Current METAR"
          kind="metar"
          now={now}
          report={weather.metar}
        />
      )}
      {weather.taf && (
        <OfficialReport
          heading="Current TAF"
          kind="taf"
          now={now}
          report={weather.taf}
        />
      )}
    </>
  );
}
