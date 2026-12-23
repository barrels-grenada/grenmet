import type { ClimateDailyResponse, ClimateDay } from "@barrelsgd/api-client";
import { InfoTable } from "@/components/pages/info-table";
import { fetchClimateDaily } from "@/lib/climate-daily";
import { stampLabel } from "@/lib/clock";

const NOT_REPORTED = "Not reported";
const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  weekday: "short",
  year: "numeric",
});

function dayLabel(date: string): string {
  const when = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(when.getTime()) ? date : DAY_FORMAT.format(when);
}

/** A missing value is never zero: it reads "Not reported". */
function figure(value: number | null | undefined, digits: number): string {
  return typeof value === "number" ? value.toFixed(digits) : NOT_REPORTED;
}

/** Table rows, newest day first. */
export function climateDailyRows(series: readonly ClimateDay[]) {
  return [...series]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((day) => [
      dayLabel(day.date),
      figure(day.precipitation_mm, 1),
      figure(day.solar_kwh_m2, 2),
    ]);
}

/**
 * Recent daily rainfall and solar radiation for a Grenada point from NASA
 * POWER (#2425). A satellite and model estimate for a grid cell, not a GMS
 * station record, and labelled so. Unavailable says so; no sample figures.
 */
export async function ClimateDailyNasa() {
  const result = await fetchClimateDaily();
  return (
    <section
      aria-labelledby="nasa-power-daily"
      className="mb-8 space-y-3 lg:mb-12"
    >
      <h2
        className="font-gm-display text-gm-heading text-heading-sm leading-heading-sm font-bold"
        id="nasa-power-daily"
      >
        Daily rainfall and sunshine from satellite estimates
      </h2>
      {result.status === "ok" ? (
        <Body data={result.data} />
      ) : (
        <p
          className="rounded-gm-card border-gm-border text-body leading-body text-gm-text-secondary border p-4"
          role="status"
        >
          Satellite rainfall and solar data are not available right now. Check
          back later.
        </p>
      )}
    </section>
  );
}

function Body({ data }: { data: ClimateDailyResponse }) {
  const series = data.series ?? [];
  const latest = series
    .map((day) => day.date)
    .sort()
    .at(-1);
  const fetchedAt = data.provenance?.fetched_at;
  return (
    <>
      <p className="text-body leading-body text-gm-text-secondary">
        Estimates for the grid cell around {data.point_name}, not a reading from
        a GMS station. Rainfall in millimetres per day; solar radiation in
        kilowatt-hours per square metre per day.
      </p>
      {data.stale && (
        <p
          className="rounded-gm-card border-gm-border bg-gm-surface text-body-sm leading-body-sm border p-3"
          role="status"
        >
          These figures are older than usual
          {latest ? `. The latest day shown is ${dayLabel(latest)}` : ""}
          {fetchedAt ? `. Last updated ${stampLabel(fetchedAt)}` : ""}. A newer
          update is expected.
        </p>
      )}
      <InfoTable
        caption={`NASA POWER daily rainfall and solar radiation, ${data.point_name}, newest day first`}
        headers={["Day", "Rainfall (mm)", "Solar radiation (kWh/m²)"]}
        monoColumns={[1, 2]}
        rows={climateDailyRows(series)}
      />
      <p className="text-body-sm leading-body-sm text-gm-text-secondary">
        <span className="font-semibold">Source:</span> {data.attribution}
        {" · "}
        <span className="font-semibold">Status:</span> External source · Not a
        GMS product
        {fetchedAt && ` · Last updated ${stampLabel(fetchedAt)}`}
      </p>
    </>
  );
}
