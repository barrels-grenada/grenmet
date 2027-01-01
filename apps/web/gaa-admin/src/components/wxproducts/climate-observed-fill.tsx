"use client";

import type { ClimateSeasonSummary } from "@barrelsgd/api-client";
import { eregisterSeasonSummary } from "@barrelsgd/api-client";
import type { ProductValues } from "@barrelsgd/gms/products";
import type { FillProps } from "./dated-fill-button";
import { DatedFillButton } from "./dated-fill-button";

type Metric = "rainfall" | "wet_days" | "tmax" | "tmin";

export const OBSERVED_METRICS: Record<string, Metric> = {
  verifyRainfallObserved: "rainfall",
  verifyWetDaysObserved: "wet_days",
  verifyTmaxObserved: "tmax",
  verifyTminObserved: "tmin",
};

const MONTH = /^(19[0-9]{2}|20[0-9]{2}|2100)-(0[1-9]|1[0-2])$/u;
const PERIOD_END = /\.$/u;
const MONTH_NAME = new Intl.DateTimeFormat("en", {
  month: "long",
  timeZone: "UTC",
});

export interface ClimateComparison {
  key: string;
  summary: ClimateSeasonSummary | null;
}

export function climateComparison(
  read: ClimateComparison | undefined,
  metric: Metric,
  typed: string
) {
  if (!read) return;
  if (!read.summary) return "The register could not be compared.";
  const figure = read.summary[metric];
  if (!figure) return;
  const { value, reason, incomplete_months, days_counted, days_expected } =
    figure;
  const coverage = `${days_counted} of ${days_expected} days`;
  if (value === null) {
    const months = incomplete_months.map((month) =>
      MONTH_NAME.format(new Date(`${month}-01T00:00:00Z`))
    );
    const detail = months.length
      ? `${reason?.replace(PERIOD_END, "")} (${months.join(", ")}).`
      : reason;
    return typed
      ? `The register has no value to compare: ${detail}`
      : `Not filled: ${detail}`;
  }
  if (!typed) return `Available from the register: ${value} (${coverage}).`;
  if (Number(typed) === value) return `Filled from the register: ${coverage}.`;
  return `Differs from the register: it gives ${value} (${coverage}).`;
}

export function ClimateObservedFill({
  compareOnly,
  date,
  onRead,
  values,
  ...props
}: FillProps & {
  compareOnly: boolean;
  onRead: (summary: ClimateSeasonSummary | null) => void;
  values: ProductValues;
}) {
  async function read(month: string, signal: AbortSignal) {
    try {
      const summary = await eregisterSeasonSummary({
        query: { month },
        signal,
      }).unwrap();
      if (!signal.aborted) onRead(summary);
      const patch: ProductValues = {};
      for (const [key, metric] of Object.entries(OBSERVED_METRICS)) {
        const value = summary[metric]?.value;
        if (value !== null && value !== undefined) patch[key] = String(value);
      }
      return { patch, notes: [] };
    } catch (error) {
      if (!signal.aborted) onRead(null);
      throw error;
    }
  }

  return (
    <DatedFillButton
      {...props}
      compare
      compareOnly={compareOnly}
      date={date && MONTH.test(date) ? date : null}
      hint=""
      prefix=""
      read={read}
      source="climate register"
      values={values}
    />
  );
}
