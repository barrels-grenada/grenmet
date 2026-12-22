import type { ClimateIndices } from "@barrelsgd/api-client";
import type { Measure } from "@/lib/units";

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
  /** The plain name; a threshold in it is a measure, so it follows the units. */
  label: readonly (string | Measure)[];
  on?: "rx1day_on" | "txx_on" | "tnn_on";
  /** What the figure measures; absent for a number of days. */
  quantity?: "rain" | "temperature";
  /** A total or a count: short of days it says how many it is from. */
  summed?: boolean;
  variable: Variable;
}

export const RAIN_METRICS: readonly Metric[] = [
  {
    code: "PRCPTOT",
    key: "prcptot",
    label: ["Total rain on wet days"],
    summed: true,
    quantity: "rain",
    variable: "rain",
  },
  {
    code: "R10mm",
    key: "r10mm",
    label: ["Days with ", { low: 10, quantity: "rain" }, " or more"],
    summed: true,
    variable: "rain",
  },
  {
    code: "R20mm",
    key: "r20mm",
    label: ["Days with ", { low: 20, quantity: "rain" }, " or more"],
    summed: true,
    variable: "rain",
  },
  {
    code: "Rx1day",
    key: "rx1day",
    label: ["Wettest day"],
    on: "rx1day_on",
    quantity: "rain",
    variable: "rain",
  },
  {
    code: "Rx5day",
    key: "rx5day",
    label: ["Wettest five days in a row"],
    quantity: "rain",
    variable: "rain",
  },
  {
    code: "SDII",
    key: "sdii",
    label: ["Average rain on a wet day"],
    quantity: "rain",
    variable: "rain",
  },
  {
    code: "CDD",
    key: "cdd",
    label: ["Longest dry spell"],
    summed: true,
    variable: "rain",
  },
  {
    code: "CWD",
    key: "cwd",
    label: ["Longest wet spell"],
    summed: true,
    variable: "rain",
  },
];

export const TEMPERATURE_METRICS: readonly Metric[] = [
  {
    code: "TXx",
    key: "txx",
    label: ["Hottest day"],
    on: "txx_on",
    quantity: "temperature",
    variable: "tx",
  },
  {
    code: "TNn",
    key: "tnn",
    label: ["Coolest night"],
    on: "tnn_on",
    quantity: "temperature",
    variable: "tn",
  },
  {
    code: "TMm",
    key: "tmm",
    label: ["Average temperature"],
    quantity: "temperature",
    variable: "tm",
  },
  {
    code: "TXge30",
    key: "txge30",
    label: ["Days reaching ", { low: 30, quantity: "temperature" }],
    summed: true,
    variable: "tx",
  },
  {
    code: "TXge35",
    key: "txge35",
    label: ["Days reaching ", { low: 35, quantity: "temperature" }],
    summed: true,
    variable: "tx",
  },
];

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

export type MetricValue =
  | { kind: "words"; words: string }
  /** `measure` for a measurement, `count` for a number of days; then a note. */
  | { kind: "figure"; count: string; measure: Measure | null; note: string };

/**
 * One figure, ready to show. A total or count made from fewer days than the
 * period has always says so, so it is never read as complete.
 */
export function metricValue(
  metric: Metric,
  indices: ClimateIndices
): MetricValue {
  const value = indices[metric.key];
  const days = daysReported(indices, metric.variable);
  if (typeof value !== "number") {
    return {
      kind: "words",
      words: isWithheld(indices, metric.variable) ? INCOMPLETE : NOT_REPORTED,
    };
  }
  let note = "";
  if (metric.summed && days < indices.expected_days) {
    note = ` (from ${days} of ${indices.expected_days} days)`;
  } else if (metric.on) {
    note = onLabel(indices[metric.on]);
  }
  const measure: Measure | null = metric.quantity
    ? {
        low: value,
        quantity: metric.quantity,
        ...(metric.quantity === "temperature" && { places: 1 }),
      }
    : null;
  return { kind: "figure", count: String(value), measure, note };
}
