import type { ClimateIndicesRecordYear } from "@barrelsgd/api-client";
import { Measure } from "@/components/measure";
import { MetricFigure, MetricTitle } from "@/components/pages/climate-values";
import { InfoTable } from "@/components/pages/info-table";
import type { Metric, Variable } from "@/lib/climate-metrics";
import { daysReported } from "@/lib/climate-metrics";

const MIN_YEARS = 2;
const NO_READINGS = "No readings";
const DAY_LABELS: Record<Variable, string> = {
  rain: "Days with a rainfall reading",
  tm: "Days with both temperatures",
  tn: "Days with a minimum temperature",
  tx: "Days with a maximum temperature",
};

/** A year on record, or a run of years with no readings between two of them. */
type Slot =
  | { label: string; row: ClimateIndicesRecordYear }
  | { label: string; row: null };

/** Oldest first, with each run of missing years kept as one visible gap. */
export function yearSlots(years: readonly ClimateIndicesRecordYear[]): Slot[] {
  const slots: Slot[] = [];
  let previous: number | null = null;
  for (const row of years) {
    if (previous !== null && row.year > previous + 1) {
      const first = previous + 1;
      const last = row.year - 1;
      slots.push({
        label: first === last ? String(first) : `${first} to ${last}`,
        row: null,
      });
    }
    slots.push({ label: String(row.year), row });
    previous = row.year;
  }
  return slots;
}

/** Years that have a published figure for one index. */
function published(
  metric: Metric,
  years: readonly ClimateIndicesRecordYear[]
): ClimateIndicesRecordYear[] {
  return years.filter((row) => typeof row.annual[metric.key] === "number");
}

interface Scale {
  high: number;
  low: number;
}

/**
 * Rain amounts and day counts run from zero, as bars must. Temperatures sit in a
 * narrow range, so their scale starts just under the lowest year.
 */
function scaleOf(metric: Metric, values: readonly number[]): Scale {
  if (metric.quantity === "temperature") {
    return {
      low: Math.floor(Math.min(...values)) - 1,
      high: Math.ceil(Math.max(...values)) + 1,
    };
  }
  return { low: 0, high: Math.max(1, Math.ceil(Math.max(...values))) };
}

function AxisValue({ metric, value }: { metric: Metric; value: number }) {
  if (!metric.quantity) return `${value} ${value === 1 ? "day" : "days"}`;
  return <Measure measure={{ low: value, quantity: metric.quantity }} />;
}

function Mark({ metric, at }: { metric: Metric; at: number | null }) {
  const percent = `${(at ?? 0).toFixed(1)}%`;
  return (
    <svg aria-hidden="true" className="bg-gm-surface block h-3 w-full">
      {metric.quantity === "temperature" ? (
        at !== null && (
          <circle className="fill-gm-blue-ink" cx={percent} cy="50%" r="5" />
        )
      ) : (
        <rect className="fill-gm-blue-ink" height="100%" width={percent} />
      )}
    </svg>
  );
}

/**
 * One row per year, drawn on the server so it shows without scripts: bars for
 * rain and day counts, dots for temperatures, over a labelled scale. SVG
 * positions, not inline styles. The table after the charts carries the same
 * figures, so the drawing is hidden from screen readers.
 */
function YearChart({
  metric,
  years,
}: {
  metric: Metric;
  years: readonly ClimateIndicesRecordYear[];
}) {
  const { low, high } = scaleOf(
    metric,
    published(metric, years).map((row) => row.annual[metric.key] ?? 0)
  );
  return (
    <div
      aria-hidden="true"
      className="rounded-gm-card border-gm-border space-y-2 border p-3"
      data-testid={`chart-${metric.key}`}
    >
      <p className="text-gm-heading text-label leading-label font-bold">
        <MetricTitle metric={metric} />
      </p>
      <ul className="space-y-2">
        {yearSlots(years).map(({ label, row }) => {
          if (!row) {
            return (
              <li
                className="border-gm-border text-body-sm leading-body-sm text-gm-text-secondary border-y border-dashed py-1"
                key={label}
              >
                {label}: no readings
              </li>
            );
          }
          const value = row.annual[metric.key];
          return (
            <li
              className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-2"
              key={label}
            >
              <span className="text-body-sm leading-body-sm text-gm-text-secondary tabular-nums">
                {label}
              </span>
              <span className="min-w-0">
                <Mark
                  at={
                    typeof value === "number"
                      ? ((value - low) / (high - low)) * 100
                      : null
                  }
                  metric={metric}
                />
                <span className="text-body-sm leading-body-sm text-gm-text-secondary block tabular-nums">
                  <MetricFigure indices={row.annual} metric={metric} />
                  {row.to_date ? ", year to date" : ""}
                  {row.provisional ? ", provisional" : ""}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <div
        className="border-gm-border text-body-sm leading-body-sm text-gm-text-secondary grid grid-cols-[3rem_minmax(0,1fr)] gap-x-2 border-t pt-1 tabular-nums"
        data-testid="chart-scale"
      >
        <span>Scale</span>
        <span className="flex justify-between gap-2">
          <span>
            <AxisValue metric={metric} value={low} />
          </span>
          <span>
            <AxisValue metric={metric} value={high} />
          </span>
        </span>
      </div>
    </div>
  );
}

/** A year's column heading, saying when it is not final. */
function yearHeading({ label, row }: Slot): string {
  const marks = [
    row?.to_date && "year to date",
    row?.provisional && "provisional",
  ].filter(Boolean);
  return marks.length > 0 ? `${label} (${marks.join(", ")})` : label;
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
  const slots = yearSlots(years);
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
            <YearChart key={metric.key} metric={metric} years={years} />
          ))}
        </div>
      )}
      {years.length >= MIN_YEARS && (
        <InfoTable
          caption={`${group} for each year on record`}
          headers={["Measure", ...slots.map(yearHeading)]}
          rows={[
            ...metrics.map((metric) => [
              <MetricTitle key={metric.key} metric={metric} />,
              ...slots.map(({ label, row }) =>
                row ? (
                  <MetricFigure
                    indices={row.annual}
                    key={label}
                    metric={metric}
                  />
                ) : (
                  NO_READINGS
                )
              ),
            ]),
            ...variables.map((variable) => [
              DAY_LABELS[variable],
              ...slots.map(({ row }) =>
                row
                  ? `${daysReported(row.annual, variable)} of ${row.annual.expected_days}`
                  : NO_READINGS
              ),
            ]),
          ]}
        />
      )}
    </div>
  );
}
