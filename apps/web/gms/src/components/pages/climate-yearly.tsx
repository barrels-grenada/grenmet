import type { ClimateIndicesRecordYear } from "@barrelsgd/api-client";
import { InfoTable } from "@/components/pages/info-table";
import type { Metric, Variable } from "@/lib/climate-metrics";
import { daysReported, metricText, metricTitle } from "@/lib/climate-metrics";

const MIN_YEARS = 2;
const DAY_LABELS: Record<Variable, string> = {
  rain: "Days with a rainfall reading",
  tm: "Days with both temperatures",
  tn: "Days with a minimum temperature",
  tx: "Days with a maximum temperature",
};

/** Years that have a published figure for one index. */
function published(
  metric: Metric,
  years: readonly ClimateIndicesRecordYear[]
): ClimateIndicesRecordYear[] {
  return years.filter((row) => typeof row.annual[metric.key] === "number");
}

/**
 * Horizontal bars from zero, one per year, drawn on the server so they show
 * without scripts. SVG widths, not inline styles. The table after the charts
 * carries the same figures, so the drawing is hidden from screen readers.
 */
function YearBars({
  metric,
  years,
}: {
  metric: Metric;
  years: readonly ClimateIndicesRecordYear[];
}) {
  const top = Math.max(
    0,
    ...published(metric, years).map((row) => row.annual[metric.key] ?? 0)
  );
  return (
    <div
      aria-hidden="true"
      className="rounded-gm-card border-gm-border space-y-2 border p-3"
      data-testid={`chart-${metric.key}`}
    >
      <p className="text-gm-heading text-label leading-label font-bold">
        {metricTitle(metric)}
      </p>
      <ul className="space-y-2">
        {years.map((row) => {
          const value = row.annual[metric.key];
          const width =
            typeof value === "number" && top > 0 ? (value / top) * 100 : 0;
          return (
            <li
              className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-2"
              key={row.year}
            >
              <span className="text-body-sm leading-body-sm text-gm-text-secondary tabular-nums">
                {row.year}
              </span>
              <span className="min-w-0">
                <svg
                  aria-hidden="true"
                  className="bg-gm-surface block h-3 w-full"
                >
                  <rect
                    className="fill-gm-blue-ink"
                    height="100%"
                    width={`${width.toFixed(1)}%`}
                  />
                </svg>
                <span className="text-body-sm leading-body-sm text-gm-text-secondary block tabular-nums">
                  {metricText(metric, row.annual)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Whole-year values of one group (rain or temperature): charts, then a table. */
export function YearlyValues({
  group,
  metrics,
  years,
}: {
  group: string;
  metrics: readonly Metric[];
  years: readonly ClimateIndicesRecordYear[];
}) {
  const charted = metrics.filter(
    (metric) => published(metric, years).length >= MIN_YEARS
  );
  const variables = [...new Set(metrics.map((metric) => metric.variable))];
  return (
    <div className="space-y-3">
      <h4 className="text-gm-heading text-body leading-body font-bold">
        {group} year by year
      </h4>
      {charted.length === 0 ? (
        <p className="text-body-sm leading-body-sm text-gm-text-secondary">
          A chart appears once at least two years have enough days reported.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {charted.map((metric) => (
            <YearBars key={metric.key} metric={metric} years={years} />
          ))}
        </div>
      )}
      {years.length >= MIN_YEARS && (
        <InfoTable
          caption={`${group} for each year on record`}
          headers={["Measure", ...years.map((row) => String(row.year))]}
          rows={[
            ...metrics.map((metric) => [
              metricTitle(metric),
              ...years.map((row) => metricText(metric, row.annual)),
            ]),
            ...variables.map((variable) => [
              DAY_LABELS[variable],
              ...years.map(
                (row) =>
                  `${daysReported(row.annual, variable)} of ${row.annual.expected_days}`
              ),
            ]),
          ]}
        />
      )}
    </div>
  );
}
