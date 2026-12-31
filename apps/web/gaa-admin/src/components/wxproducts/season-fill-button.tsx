"use client";

import type { PublicSeasonSummary } from "@barrelsgd/api-client";
import { eregisterPublicSeasonSummary } from "@barrelsgd/api-client";
import type { ProductValues } from "@barrelsgd/gms/products";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { format, parseISO } from "date-fns";
import { useEffect, useEffectEvent, useState } from "react";
import { reportError } from "@/lib/report-error";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/u;
const OBSERVED = [
  {
    key: "verifyRainfallObserved",
    label: "Rainfall",
    metric: "rainfall_mm",
    missing: "incomplete_rain_months",
    variable: "rainfall",
  },
  {
    key: "verifyWetDaysObserved",
    label: "Wet days",
    metric: "wet_days",
    missing: "incomplete_rain_months",
    variable: "rainfall",
  },
  {
    key: "verifyTmaxObserved",
    label: "Tmax",
    metric: "mean_tmax_c",
    missing: "incomplete_tx_months",
    variable: "daily maximum temperature",
  },
  {
    key: "verifyTminObserved",
    label: "Tmin",
    metric: "mean_tmin_c",
    missing: "incomplete_tn_months",
    variable: "daily minimum temperature",
  },
] as const;

const monthName = (date: string, withYear = false) =>
  format(parseISO(date), withYear ? "MMMM yyyy" : "MMMM");
const list = new Intl.ListFormat("en", { type: "conjunction" });

function periodName(summary: PublicSeasonSummary) {
  const { period_start: start, period_end: end } = summary;
  return `${monthName(start, start.slice(0, 4) !== end.slice(0, 4))} to ${monthName(end, true)}`;
}

type Feedback = { month: string } & (
  | { summary: PublicSeasonSummary | null }
  | { error: true }
);

export function SeasonFillButton({
  disabled,
  month,
  onFill,
  values,
}: {
  disabled: boolean;
  month: string;
  onFill: (patch: ProductValues, month: string) => string[];
  values: ProductValues;
}) {
  const [requestedMonth, setRequestedMonth] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [filled, setFilled] = useState<
    Record<string, { month: string; period: string; value: string }>
  >({});
  const fill = useEffectEvent(async (signal: AbortSignal) => {
    setFeedback(null);
    try {
      const { summary } = await eregisterPublicSeasonSummary({
        query: { month },
        signal,
      }).unwrap();
      if (signal.aborted) return;
      if (summary) {
        const patch: ProductValues = {};
        for (const { key, metric } of OBSERVED) {
          const value = summary[metric];
          if (value !== null) patch[key] = String(value);
        }
        const period = periodName(summary);
        const written = onFill(patch, month);
        setFilled((previous) => ({
          ...previous,
          ...Object.fromEntries(
            written.map((key) => [
              key,
              { month, period, value: patch[key] ?? "" },
            ])
          ),
        }));
      }
      setFeedback({ month, summary: summary ?? null });
    } catch (cause) {
      if (signal.aborted) return;
      reportError(cause, "wxproducts");
      setFeedback({ month, error: true });
    } finally {
      if (!signal.aborted) setRequestedMonth("");
    }
  });

  useEffect(() => {
    if (!requestedMonth) return;
    if (disabled || requestedMonth !== month) {
      setRequestedMonth("");
      return;
    }
    const controller = new AbortController();
    void fill(controller.signal);
    return () => controller.abort();
  }, [disabled, month, requestedMonth]);

  const current = feedback?.month === month ? feedback : null;
  const summary = current && "summary" in current ? current.summary : null;
  const stale = new Map<string, string[]>();
  for (const { key, label } of OBSERVED) {
    const source = filled[key];
    if (source && source.month !== month && source.value === values[key]) {
      stale.set(source.period, [...(stale.get(source.period) ?? []), label]);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        disabled={disabled || requestedMonth === month || !MONTH.test(month)}
        onClick={() => setRequestedMonth(month)}
        size="sm"
        type="button"
        variant="outline"
      >
        Fill from the register
      </Button>
      <div
        aria-live="polite"
        className="text-muted-foreground space-y-0.5 text-xs"
      >
        <p>
          Enter the 7-day wet spell observation and all normal ranges by hand.
        </p>
        {requestedMonth && requestedMonth === month ? (
          <p>Reading the register…</p>
        ) : null}
        {current && "error" in current ? (
          <p className="text-destructive">
            The register could not be read. Nothing was filled.
          </p>
        ) : null}
        {current && "summary" in current && !summary ? (
          <p>
            The three-month period has not ended. No observations were filled.
          </p>
        ) : null}
        {summary ? (
          <p>
            From the eRegister, station {summary.station_id},{" "}
            {periodName(summary)}.{summary.provisional ? " Provisional." : ""}
          </p>
        ) : null}
        {summary
          ? OBSERVED.map(({ key, label, metric, missing, variable }) =>
              !values[key]?.trim() && summary[metric] === null ? (
                <p key={key}>
                  {label}: {variable} is missing for more than 3 days in{" "}
                  {list.format(summary[missing].map((date) => monthName(date)))}
                  .
                </p>
              ) : null
            )
          : null}
        {[...stale].map(([period, labels]) => (
          <p key={period}>
            {list.format(labels)} still from {period}. Review these values for
            the new month.
          </p>
        ))}
      </div>
    </div>
  );
}
