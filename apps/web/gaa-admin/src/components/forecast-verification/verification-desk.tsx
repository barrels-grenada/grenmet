"use client";

import type {
  DayWind,
  ForecastVerification,
  RainScores,
  ValueScores,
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
  if (value === null || value === undefined) return "No value";
  // A small negative number rounds to zero, never to "-0.0".
  return `${(Number(value.toFixed(digits)) + 0).toFixed(digits)}${unit}`;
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
          label={`Min temperature error, 7 AM to 7 AM (MAE, ${s.min_scored_days} days)`}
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

function dayCount(days: number, few: boolean): string {
  return few ? `${days} (few)` : String(days);
}

const TH = "px-3 py-2";
const TD = "px-3 py-2 text-right whitespace-nowrap tabular-nums";

function ValueRow({
  name,
  scores,
  unit,
}: {
  name: string;
  scores: ValueScores;
  unit: string;
}) {
  return (
    <tr>
      <th className="px-3 py-2 text-left font-medium" scope="row">
        {name}
      </th>
      <td className={TD}>{dayCount(scores.days, scores.small_sample)}</td>
      <td className={TD}>{num(scores.bias, unit)}</td>
      <td className={TD}>{num(scores.mae, unit)}</td>
      <td className={TD}>{num(scores.rmse, unit)}</td>
      <td className={TD}>
        {rate(scores.share_within)} within {scores.within}
        {unit}
      </td>
      <td className={TD}>{num(scores.skill, "", 2)}</td>
      <td className={TD}>
        {dayCount(scores.compared_days, scores.compared_small_sample)}
      </td>
    </tr>
  );
}

function RainRow({ name, scores }: { name: string; scores: RainScores }) {
  return (
    <tr>
      <th className="px-3 py-2 text-left font-medium" scope="row">
        {name}
      </th>
      <td className={TD}>{dayCount(scores.days, scores.small_sample)}</td>
      <td className={TD}>{rate(scores.hit_rate)}</td>
      <td className={TD}>{rate(scores.false_alarm_rate)}</td>
      <td className={TD}>{num(scores.frequency_bias, "", 2)}</td>
      <td className={TD}>{num(scores.peirce, "", 2)}</td>
    </tr>
  );
}

function Measures({ report }: { report: ForecastVerification }) {
  const m = report.summary.measures;
  if (!m) return null;
  return (
    <section aria-labelledby="fv-measures" className="space-y-3">
      <h2 className="text-xl font-semibold" id="fv-measures">
        Measures
      </h2>
      <p className="text-muted-foreground text-sm">
        Errors are forecast minus observed. Skill compares the mean absolute
        error with persistence, “tomorrow is like today”: today’s maximum, last
        night’s minimum, and for the other values the last full day. Today is
        the day the forecast was made. A skill of 1 is perfect, 0 is no better,
        below 0 is worse. “Few” marks fewer than 30 days: the number can still
        change a lot.
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <caption className="sr-only">Temperature and wind</caption>
          <thead className="bg-muted text-left">
            <tr>
              <th className={TH} scope="col">
                Value
              </th>
              {[
                "Days",
                "Bias (ME)",
                "MAE",
                "RMSE",
                "Right",
                "Skill over persistence",
                "Days compared",
              ].map((label) => (
                <th className={`${TH} text-right`} key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            <ValueRow name="Maximum" scores={m.maximum_c} unit=" °C" />
            <ValueRow
              name="Minimum, 7 AM to 7 AM"
              scores={m.minimum_c}
              unit=" °C"
            />
            <ValueRow
              name="Minimum, Tonight"
              scores={m.tonight_minimum_c}
              unit=" °C"
            />
            <ValueRow name="Highest wind" scores={m.wind_kt} unit=" kt" />
          </tbody>
        </table>
      </div>
      <p className="text-sm">
        Wind direction right (in the forecast sector or within{" "}
        {m.wind_direction.within}°): {rate(m.wind_direction.share_right)} of{" "}
        {dayCount(m.wind_direction.days, m.wind_direction.small_sample)} days.
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <caption className="sr-only">Rain</caption>
          <thead className="bg-muted text-left">
            <tr>
              <th className={TH} scope="col">
                Rain
              </th>
              {[
                "Days",
                "Hit rate (POD)",
                "False alarm rate (POFD)",
                "Frequency bias",
                "Peirce score",
              ].map((label) => (
                <th className={`${TH} text-right`} key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            <RainRow name="Forecast, all days" scores={m.rain} />
            <RainRow
              name="Forecast, days with both"
              scores={m.rain_compared.published}
            />
            <RainRow
              name="Persistence, days with both"
              scores={m.rain_compared.persistence}
            />
          </tbody>
        </table>
      </div>
      <p className="text-sm">
        The rain reading and the forecast day share {m.rain_shared_hours} of 24
        hours. Days without a chance of rain in the forecast:{" "}
        {m.rain_not_given_days}.
      </p>
    </section>
  );
}

/** The upper end of the forecast range against the highest hourly wind. */
type WindWithWindow = DayWind & { window_complete?: boolean };

function Wind({ wind }: { wind: WindWithWindow | null | undefined }) {
  const note = windNote(wind);
  return (
    <>
      {`${num(wind?.forecast_max_kt ?? wind?.forecast_min_kt, "", 0)} / ${num(wind?.observed_max_kt, "", 0)}${note ? " " : ""}`}
      {note ? (
        // On its own lines: beside the values it pushes the rain off the screen.
        <span className="text-muted-foreground block text-xs whitespace-normal">
          {`(${note})`}
        </span>
      ) : null}
    </>
  );
}

/** Why the wind of this day has no score, if so. */
function windNote(wind: WindWithWindow | null | undefined): string | null {
  const hours = wind?.observed_hours;
  if (hours === null || hours === undefined) {
    return null;
  }
  if (wind?.window_complete === false) {
    return `${hours} approved hours, window still open`;
  }
  // Earlier responses used 18 hours.
  const required = wind?.required_hours ?? 18;
  return hours < required
    ? `${hours} of ${required} approved hours, not scored`
    : null;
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
      <td className={TD}>
        {num(day.forecast_tonight_min_c)} / {num(day.observed_tonight_min_c)}
      </td>
      <td className={TD}>
        <Wind wind={day.wind} />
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

/** Days that wait for the nightly job after a change of the rules. */
function Waiting({ days }: { days: number }) {
  if (days === 0) {
    return null;
  }
  return (
    <p role="status">
      {days === 1 ? "1 day is" : `${days} days are`} left out: the scores are
      being worked out again and return after 2:20 AM.
    </p>
  );
}

function Days({ days, waiting }: { days: VerificationDay[]; waiting: number }) {
  if (days.length === 0) {
    return waiting > 0 ? null : <p>No forecast was matched in this window.</p>;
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
              Min °C, 7 AM to 7 AM (forecast / observed)
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Min error (°C)
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Tonight min °C (forecast / observed)
            </th>
            <th className="px-3 py-2 text-right" scope="col">
              Highest wind kt (forecast / observed)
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
  const waiting = result.data.waiting_days ?? 0;
  return (
    <div className="space-y-5">
      <Waiting days={waiting} />
      <Summary report={result.data} />
      <Measures report={result.data} />
      <Days days={result.data.days} waiting={waiting} />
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
