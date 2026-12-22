import type {
  ClimateIndices,
  ClimateIndicesRecordYear,
  ClimateIndicesYear,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { Measure } from "@/components/measure";
import { MetricFigure, MetricTitle } from "@/components/pages/climate-values";
import { YearlyValues } from "@/components/pages/climate-yearly";
import { InfoTable } from "@/components/pages/info-table";
import type { ClimateIndicesResult } from "@/lib/climate-indices";
import type { Metric, Variable } from "@/lib/climate-metrics";
import {
  daysReported,
  isWithheld,
  RAIN_METRICS,
  TEMPERATURE_METRICS,
} from "@/lib/climate-metrics";

const MONTH_PERIOD = /^\d{4}-(\d{2})$/u;
const FOUR_DIGITS = /^\d{4}$/u;
const FIRST_YEAR = 2015;
const MAX_MISSING_YEAR = 15;
const MONTH_FORMAT = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
});
const VARIABLE_NAMES: Record<Variable, string> = {
  rain: "rainfall",
  tm: "days with both temperatures",
  tn: "minimum temperature",
  tx: "maximum temperature",
};

export interface Group {
  days: (indices: ClimateIndices) => string;
  metrics: readonly Metric[];
  name: "Rain" | "Temperature";
}

export const RAIN_GROUP: Group = {
  days: (indices) =>
    `${indices.rain_days_reported} of ${indices.expected_days}`,
  metrics: RAIN_METRICS,
  name: "Rain",
};

export const TEMPERATURE_GROUP: Group = {
  days: (indices) =>
    `Maximum ${indices.tx_days}, minimum ${indices.tn_days}, both ${indices.tmm_days}, of ${indices.expected_days}`,
  metrics: TEMPERATURE_METRICS,
  name: "Temperature",
};

const GROUPS: readonly Group[] = [RAIN_GROUP, TEMPERATURE_GROUP];

function periodLabel(period: string): string {
  const month = MONTH_PERIOD.exec(period);
  if (!month) return period;
  const when = new Date(`${period}-01T00:00:00Z`);
  return Number.isNaN(when.getTime()) ? period : MONTH_FORMAT.format(when);
}

/**
 * One plain-language line per period that has readings but too few days, for
 * example "Year 2026: not enough days reported: rainfall 212 of 365".
 */
export function incompleteNotes(data: ClimateIndicesYear): string[] {
  const periods: [string, ClimateIndices][] = [
    ...data.months.map((month): [string, ClimateIndices] => [
      periodLabel(month.period),
      month,
    ]),
    [`Year ${data.year}`, data.annual],
  ];
  const notes: string[] = [];
  for (const [label, indices] of periods) {
    const parts = (Object.keys(VARIABLE_NAMES) as Variable[])
      .filter((variable) => isWithheld(indices, variable))
      .map(
        (variable) =>
          `${VARIABLE_NAMES[variable]} ${daysReported(indices, variable)} of ${indices.expected_days}`
      );
    if (parts.length === 0) continue;
    const isYear = !MONTH_PERIOD.test(indices.period);
    const gapOnly =
      isYear &&
      (Object.keys(VARIABLE_NAMES) as Variable[])
        .filter((variable) => isWithheld(indices, variable))
        .every(
          (variable) =>
            indices.expected_days - daysReported(indices, variable) <=
            MAX_MISSING_YEAR
        );
    notes.push(
      gapOnly
        ? `${label}: a month has too few days reported (${parts.join(", ")} days reported)`
        : `${label}: not enough days reported: ${parts.join(", ")}`
    );
  }
  return notes;
}

/** One row per month, then the year, for one group of indices. */
export function climateIndexRows(
  data: ClimateIndicesYear,
  { days, metrics }: Group
): ReactNode[][] {
  const periods: [string, ClimateIndices][] = [
    ...data.months.map((month): [string, ClimateIndices] => [
      periodLabel(month.period),
      month,
    ]),
    [`Year ${data.year}`, data.annual],
  ];
  return periods.map(([label, indices]) => [
    label,
    ...metrics.map((metric) => (
      <MetricFigure indices={indices} key={metric.key} metric={metric} />
    )),
    <span className="sm:whitespace-nowrap" key="days">
      {days(indices)}
    </span>,
  ]);
}

/** Years offered by the picker, newest first. */
export function yearOptions(currentYear: number): number[] {
  return Array.from(
    { length: Math.max(1, currentYear - FIRST_YEAR + 1) },
    (_, index) => currentYear - index
  );
}

/** A `?year=` value inside the offered range, else the current year. */
export function parseYear(
  value: string | string[] | undefined,
  currentYear: number
): number {
  const text = Array.isArray(value) ? value[0] : value;
  const year = text && FOUR_DIGITS.test(text) ? Number(text) : Number.NaN;
  return year >= FIRST_YEAR && year <= currentYear ? year : currentYear;
}

/**
 * Grenada climate indices (the Climpact ones that need no baseline period) from
 * the eRegister, grouped as rain and temperature, per month and year (#992). The year picker is a plain GET
 * form, so it works before hydration and with scripts off.
 */
export function ClimateIndicesSection({
  currentYear,
  result,
  year,
}: {
  currentYear: number;
  result: ClimateIndicesResult;
  year: number;
}) {
  return (
    <section aria-labelledby="climate-indices" className="space-y-3">
      <h2
        className="font-gm-display text-gm-heading text-heading-sm leading-heading-sm font-bold"
        id="climate-indices"
      >
        Climate indices for Grenada
      </h2>
      <form
        action="#climate-indices"
        className="flex flex-wrap items-end gap-3"
        method="get"
      >
        <label
          className="text-gm-heading text-label leading-label font-bold"
          htmlFor="climate-indices-year"
        >
          Year
        </label>
        <select
          className="rounded-gm-card border-gm-border bg-gm-surface text-gm-heading text-body leading-body focus-visible:shadow-gm-focus border px-3 py-2 focus-visible:outline-none"
          defaultValue={String(year)}
          id="climate-indices-year"
          name="year"
        >
          {yearOptions(currentYear).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <button
          className="rounded-gm-card border-gm-border text-gm-heading text-body leading-body focus-visible:shadow-gm-focus border px-3 py-2 font-semibold focus-visible:outline-none"
          type="submit"
        >
          Show year
        </button>
      </form>
      {result.status === "ok" ? (
        <Body data={result.data} years={result.years} />
      ) : (
        <p
          className="rounded-gm-card border-gm-border text-body leading-body text-gm-text-secondary border p-4"
          role="status"
        >
          {result.status === "no-data"
            ? `No register observations are available for ${year} yet.`
            : "Climate indices are not available right now. Check back later."}
        </p>
      )}
      {result.status === "no-data" && result.years.length > 0 && (
        <Yearly years={result.years} />
      )}
    </section>
  );
}

function Yearly({ years }: { years: readonly ClimateIndicesRecordYear[] }) {
  return (
    <div className="space-y-4">
      <h3 className="text-gm-heading text-body leading-body font-bold">
        Yearly values
      </h3>
      {GROUPS.map((group) => (
        <YearlyValues
          group={group.name}
          key={group.name}
          metrics={group.metrics}
          years={years}
        />
      ))}
    </div>
  );
}

function Body({
  data,
  years,
}: {
  data: ClimateIndicesYear;
  years: readonly ClimateIndicesRecordYear[];
}) {
  return (
    <>
      <p className="text-body leading-body text-gm-text-secondary">
        Calculated from the daily register at the airport station, using the
        Climpact definitions. Readings are counted by UTC date, and rain read at
        8 AM counts for that day. A wet day has{" "}
        <Measure measure={{ low: 1, quantity: "rain" }} /> of rain or more. A
        dash means the figure was not reported, not zero. A total or count made
        from fewer days than the period has says how many days it is from.
        Incomplete means too many days are missing to publish the figure:
        following the WMO ETCCDI rule, a month needs at most 3 missing days and
        a year at most 15, with no incomplete month. The current year therefore
        reads incomplete until it is nearly over. The wettest five days in a row
        may start in the previous month; a run with a missing day is skipped and
        the largest complete run is shown.
      </p>
      {data.provisional && (
        <p
          className="rounded-gm-card border-gm-border bg-gm-surface text-body-sm leading-body-sm border p-3"
          role="status"
        >
          <span className="font-semibold">Provisional:</span> not every reading
          for {data.year} has been accepted yet, so these figures may change.
        </p>
      )}
      {GROUPS.map((group) => (
        <div className="space-y-2" key={group.name}>
          <h3 className="text-gm-heading text-body leading-body font-bold">
            {group.name}
          </h3>
          <InfoTable
            caption={`${group.name} by month, ${data.year}, with the year as the last row`}
            headers={[
              "Period",
              ...group.metrics.map((metric) => (
                <MetricTitle key={metric.key} metric={metric} />
              )),
              "Days read",
            ]}
            rows={climateIndexRows(data, group)}
          />
        </div>
      ))}
      <IncompleteNotes notes={incompleteNotes(data)} />
      <Yearly years={years} />
    </>
  );
}

function IncompleteNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-gm-heading text-label leading-label font-bold">
        Periods with too few days reported
      </p>
      <ul className="text-body-sm leading-body-sm text-gm-text-secondary list-disc pl-5">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  );
}
