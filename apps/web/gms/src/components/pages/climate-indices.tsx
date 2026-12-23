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
  metricValue,
  RAIN_METRICS,
  TEMPERATURE_METRICS,
} from "@/lib/climate-metrics";

const MONTH_PERIOD = /^\d{4}-(\d{2})$/u;
const FOUR_DIGITS = /^\d{4}$/u;
const MIN_QUERY_YEAR = 1900;
const FALLBACK_FIRST_YEAR = 2015;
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
    [`Year ${data.year}${data.to_date ? " to date" : ""}`, data.annual],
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
    [`Year ${data.year}${data.to_date ? " to date" : ""}`, data.annual],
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

/** Keep gaps in the record selectable, newest year first. */
function yearOptions(
  currentYear: number,
  selectedYear: number,
  years: readonly ClimateIndicesRecordYear[] | null
): number[] {
  // No series, or an empty one: offer at least what the picker always had.
  let first = years?.length ? currentYear : FALLBACK_FIRST_YEAR;
  for (const { year } of years ?? []) {
    if (year >= MIN_QUERY_YEAR && year < first) first = year;
  }
  const options = Array.from(
    { length: currentYear - first + 1 },
    (_, index) => currentYear - index
  );
  // A direct link can predate the record, or the yearly series may be down.
  if (selectedYear < first) options.push(selectedYear);
  return options;
}

/** Validate a direct link before fetching the station record. */
export function parseYear(
  value: string | string[] | undefined,
  currentYear: number
): number {
  const text = Array.isArray(value) ? value[0] : value;
  const year = text && FOUR_DIGITS.test(text) ? Number(text) : Number.NaN;
  return year >= MIN_QUERY_YEAR && year <= currentYear ? year : currentYear;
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
  const years = result.status === "unavailable" ? null : result.years;
  return (
    <section
      aria-labelledby="climate-indices"
      className="mb-8 space-y-3 lg:mb-12"
    >
      <h2
        className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm font-bold"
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
          className="rounded-gm-card border-gm-border-input bg-gm-surface text-gm-heading text-body-base leading-body-base focus-visible:shadow-gm-focus min-h-11 border px-3 py-2 focus-visible:outline-none"
          defaultValue={String(year)}
          id="climate-indices-year"
          name="year"
        >
          {yearOptions(currentYear, year, years).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <button
          className="rounded-gm-card border-gm-border-input text-gm-heading text-body leading-body focus-visible:shadow-gm-focus min-h-11 border px-3 py-2 font-semibold focus-visible:outline-none"
          type="submit"
        >
          Show year
        </button>
      </form>
      {result.status !== "unavailable" && <Method />}
      {result.status === "ok" ? (
        <Body data={result.data} />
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
      {result.status !== "unavailable" && <Yearly years={years} />}
    </section>
  );
}

/** How the figures are made; shown also when the picked year is empty. */
function Method() {
  return (
    <div className="text-body leading-body text-gm-text-secondary space-y-2">
      <p>
        Calculated from the daily register at the airport station, using the
        Climpact definitions. Readings are counted by UTC date. The highest
        24-hour rain total recorded at any hour of that date counts, not only
        the 8 AM one. One temperature reading is enough for a day to count, for
        the maximum or the minimum. The calculation skips a reading it can't
        parse. A wet day has <Measure measure={{ low: 1, quantity: "rain" }} />{" "}
        of rain or more.
      </p>
      <p>
        A dash means the figure was not reported, not zero. A total or count
        made from fewer days than the period has says how many days it is from.
        Incomplete means too many days are missing to publish the figure:
        following the WMO ETCCDI rule, a month needs at most 3 missing days and
        a year at most 15, with no incomplete month. A year that is not over yet
        is marked year to date. The wettest five days in a row may start in the
        previous month; five days with one missing are skipped. A dry or wet
        spell counts in the year it ends, so it may start the year before; a
        monthly figure looks only inside the month. A day without a rain total
        ends a spell.
      </p>
    </div>
  );
}

function Yearly({
  years,
}: {
  years: readonly ClimateIndicesRecordYear[] | null;
}) {
  if (years === null) {
    return (
      <p
        className="text-body-sm leading-body-sm text-gm-text-secondary"
        role="status"
      >
        Yearly values are not available right now. Check back later.
      </p>
    );
  }
  if (years.length === 0) return null;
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

function hasFigure(data: ClimateIndicesYear, group: Group) {
  return [...data.months, data.annual].some((period) =>
    group.metrics.some(
      (metric) => metricValue(metric, period).kind === "figure"
    )
  );
}

function Body({ data }: { data: ClimateIndicesYear }) {
  return (
    <>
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
          {hasFigure(data, group) ? (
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
          ) : (
            <p className="text-body leading-body text-gm-text-secondary">
              Too few days were reported in {data.year} to show{" "}
              {group.name.toLowerCase()} figures.
            </p>
          )}
        </div>
      ))}
      <IncompleteNotes notes={incompleteNotes(data)} />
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
