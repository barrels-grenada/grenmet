import type { ClimateIndices } from "@barrelsgd/api-client";

/**
 * How the climate indices read on the page (#992): plain names and units
 * (Climpact user guide, appendix A), and the days each figure is based on.
 */

/** An unreported figure is a dash, never zero. */
const NOT_REPORTED = "—";
/** A value withheld for too few days reported reads as words, not as a number. */
const INCOMPLETE = "Incomplete";

export type Variable = "rain" | "tx" | "tn" | "tm";

export interface Metric {
  /** Climpact short name, shown beside the plain name. */
  code: string;
  digits: number;
  key:
    | "prcptot"
    | "r10mm"
    | "r20mm"
    | "rx1day"
    | "rx5day"
    | "sdii"
    | "cdd"
    | "cwd"
    | "txx"
    | "tnn"
    | "tmm"
    | "txge30"
    | "txge35";
  label: string;
  on?: "rx1day_on" | "txx_on" | "tnn_on";
  /** A total or a count: short of days it says how many it is from. */
  summed?: boolean;
  unit: "mm" | "days" | "°C";
  variable: Variable;
}

export const RAIN_METRICS: readonly Metric[] = [
  {
    code: "PRCPTOT",
    digits: 1,
    key: "prcptot",
    label: "Total rain on wet days",
    summed: true,
    unit: "mm",
    variable: "rain",
  },
  {
    code: "R10mm",
    digits: 0,
    key: "r10mm",
    label: "Days with 10 mm or more",
    summed: true,
    unit: "days",
    variable: "rain",
  },
  {
    code: "R20mm",
    digits: 0,
    key: "r20mm",
    label: "Days with 20 mm or more",
    summed: true,
    unit: "days",
    variable: "rain",
  },
  {
    code: "Rx1day",
    digits: 1,
    key: "rx1day",
    label: "Wettest day",
    on: "rx1day_on",
    unit: "mm",
    variable: "rain",
  },
  {
    code: "Rx5day",
    digits: 1,
    key: "rx5day",
    label: "Wettest five days in a row",
    unit: "mm",
    variable: "rain",
  },
  {
    code: "SDII",
    digits: 1,
    key: "sdii",
    label: "Average rain on a wet day",
    unit: "mm",
    variable: "rain",
  },
  {
    code: "CDD",
    digits: 0,
    key: "cdd",
    label: "Longest dry spell",
    summed: true,
    unit: "days",
    variable: "rain",
  },
  {
    code: "CWD",
    digits: 0,
    key: "cwd",
    label: "Longest wet spell",
    summed: true,
    unit: "days",
    variable: "rain",
  },
];

export const TEMPERATURE_METRICS: readonly Metric[] = [
  {
    code: "TXx",
    digits: 1,
    key: "txx",
    label: "Hottest day",
    on: "txx_on",
    unit: "°C",
    variable: "tx",
  },
  {
    code: "TNn",
    digits: 1,
    key: "tnn",
    label: "Coolest night",
    on: "tnn_on",
    unit: "°C",
    variable: "tn",
  },
  {
    code: "TMm",
    digits: 1,
    key: "tmm",
    label: "Average temperature",
    unit: "°C",
    variable: "tm",
  },
  {
    code: "TXge30",
    digits: 0,
    key: "txge30",
    label: "Days reaching 30 °C",
    summed: true,
    unit: "days",
    variable: "tx",
  },
  {
    code: "TXge35",
    digits: 0,
    key: "txge35",
    label: "Days reaching 35 °C",
    summed: true,
    unit: "days",
    variable: "tx",
  },
];

export function metricTitle(metric: Metric): string {
  return `${metric.label}, ${metric.code} (${metric.unit})`;
}

export function daysReported(
  indices: ClimateIndices,
  variable: Variable
): number {
  if (variable === "rain") return indices.rain_days_reported;
  if (variable === "tx") return indices.tx_days;
  if (variable === "tn") return indices.tn_days;
  return indices.tmm_days;
}

export function isWithheld(
  indices: ClimateIndices,
  variable: Variable
): boolean {
  return (
    indices.incomplete.includes(variable) && daysReported(indices, variable) > 0
  );
}

const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function onLabel(date: string | null | undefined): string {
  if (!date) return "";
  const when = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(when.getTime()) ? "" : ` (${DAY_FORMAT.format(when)})`;
}

/**
 * One figure in words. A total or count made from fewer days than the period
 * has always says so, so it is never read as complete.
 */
export function metricText(metric: Metric, indices: ClimateIndices): string {
  const value = indices[metric.key];
  const days = daysReported(indices, metric.variable);
  if (typeof value !== "number") {
    return isWithheld(indices, metric.variable) ? INCOMPLETE : NOT_REPORTED;
  }
  const figure = value.toFixed(metric.digits);
  if (metric.summed && days < indices.expected_days) {
    return `${figure} (from ${days} of ${indices.expected_days} days)`;
  }
  return metric.on ? `${figure}${onLabel(indices[metric.on])}` : figure;
}
