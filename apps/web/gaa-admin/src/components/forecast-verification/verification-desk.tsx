"use client";

import type {
  ForecastVerification,
  VerificationDay,
} from "@barrelsgd/api-client";
import {
  useForecastVerificationOrgMbia,
  useOrganisationsListMine,
} from "@barrelsgd/api-client";
import { useState } from "react";
import { startOrganisation } from "@/lib/start-organisation";

const WINDOWS = [7, 30, 90] as const;

const OUTCOME_LABEL = {
  correct_negative: "Correct: no rain",
  false_alarm: "False alarm",
  hit: "Hit",
  miss: "Miss",
} as const;

/** A missing value prints "No value", never zero: it was not recorded or not approved yet. */
function num(value: number | null | undefined, unit = "", digits = 1): string {
  return value === null || value === undefined
    ? "No value"
    : `${value.toFixed(digits)}${unit}`;
}

function rate(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "No value"
    : `${Math.round(value * 100)}%`;
}

function rainForecast(value: boolean | null): string {
  if (value === null) return "No value";
  return value ? "Rain" : "No rain";
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border px-3 py-2">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Summary({ report }: { report: ForecastVerification }) {
  const s = report.summary;
  return (
    <section aria-labelledby="fv-summary" className="space-y-3">
      <h2 className="text-xl font-semibold" id="fv-summary">
        Scores, {report.start} to {report.end}
      </h2>
      <p className="text-muted-foreground text-sm">{report.basis}</p>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label="Days with a forecast"
          value={String(s.days_with_forecast)}
        />
        <Stat
          label={`Max temperature error (MAE, ${s.max_scored_days} days)`}
          value={num(s.max_mae_c, " °C")}
        />
        <Stat
          label={`Min temperature error (MAE, ${s.min_scored_days} days)`}
          value={num(s.min_mae_c, " °C")}
        />
        <Stat label="Days scored for rain" value={String(s.rain_scored_days)} />
        <Stat label="Rain hit rate (POD)" value={rate(s.hit_rate)} />
        <Stat
          label="False alarm ratio (FAR)"
          value={rate(s.false_alarm_ratio)}
        />
        <Stat label="Critical success index (CSI)" value={rate(s.csi)} />
        <Stat
          label="Hits / misses / false alarms / correct no-rain"
          value={`${s.hits} / ${s.misses} / ${s.false_alarms} / ${s.correct_negatives}`}
        />
      </dl>
    </section>
  );
}

function DayRow({ day }: { day: VerificationDay }) {
  return (
    <tr>
      <th
        className="px-3 py-2 text-left font-medium whitespace-nowrap"
        scope="row"
      >
        {day.day}
      </th>
      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
        {num(day.forecast_max_c)} / {num(day.observed_max_c)}
      </td>
      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
        {num(day.max_abs_error_c)}
      </td>
      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
        {num(day.forecast_min_c)} / {num(day.observed_min_c)}
      </td>
      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
        {num(day.min_abs_error_c)}
      </td>
      <td className="px-3 py-2">
        {rainForecast(day.forecast_rain)}, observed{" "}
        {num(day.observed_rain_mm, " mm")}
      </td>
      <td className="px-3 py-2">
        {day.rain_outcome ? OUTCOME_LABEL[day.rain_outcome] : "Not scored"}
      </td>
    </tr>
  );
}

function Days({ days }: { days: VerificationDay[] }) {
  if (days.length === 0) {
    return <p>No forecast was matched in this window.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <caption className="sr-only">
          Daily forecast against observation, newest day first
        </caption>
        <thead className="bg-muted text-left">
          <tr>
            <th className="px-3 py-2" scope="col">
              Day
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Max °C (forecast / observed)
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Max error (°C)
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Min °C (forecast / observed)
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Min error (°C)
            </th>
            <th className="px-3 py-2" scope="col">
              Rain (forecast, observed)
            </th>
            <th className="px-3 py-2" scope="col">
              Rain result
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {days.map((day) => (
            <DayRow day={day} key={day.day} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Report({
  days,
  organisationId,
}: {
  days: number;
  organisationId: string;
}) {
  const result = useForecastVerificationOrgMbia(
    {
      headers: { "X-Barrels-Organisation": organisationId },
      query: { days },
    },
    { query: { retry: false } }
  );
  if (result.isPending) return <p role="status">Loading…</p>;
  if (result.isError) {
    const status = (result.error as { status?: number } | null)?.status;
    return (
      <p role="alert">
        {status === 403
          ? "Your account cannot view forecast verification."
          : "The scores could not be loaded. Try again later."}
      </p>
    );
  }
  return (
    <div className="space-y-5">
      <Summary report={result.data} />
      <Days days={result.data.days} />
    </div>
  );
}

export function VerificationDesk() {
  const [days, setDays] = useState<number>(30);
  const mine = useOrganisationsListMine({ query: { retry: false } });
  if (mine.isPending) return <p role="status">Loading…</p>;
  const memberships = (mine.data ?? []).filter((m) => m.status === "active");
  const organisationId = startOrganisation(memberships);
  if (mine.isError || organisationId === null) {
    return (
      <p role="alert">
        {mine.isError
          ? "Your organisations could not be loaded."
          : "You are not a member of an organisation with forecast verification."}
      </p>
    );
  }
  return (
    <div className="space-y-5">
      <label className="block space-y-1 text-sm">
        <span className="block">Window (days, ending yesterday)</span>
        <select
          className="rounded-md border px-2 py-1"
          onChange={(event) => setDays(Number(event.target.value))}
          value={days}
        >
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </label>
      <Report days={days} organisationId={organisationId} />
    </div>
  );
}
