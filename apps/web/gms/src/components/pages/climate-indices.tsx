import type { ClimateIndices, ClimateIndicesYear } from "@barrelsgd/api-client";
import { InfoTable } from "@/components/pages/info-table";
import type { ClimateIndicesResult } from "@/lib/climate-indices";

/** An unreported figure is a dash, never zero. */
export const NOT_REPORTED = "—";
const MONTH_PERIOD = /^\d{4}-(\d{2})$/u;
const FOUR_DIGITS = /^\d{4}$/u;
const FIRST_YEAR = 2015;
const MONTH_FORMAT = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
});
const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function periodLabel(period: string): string {
  const month = MONTH_PERIOD.exec(period);
  if (!month) return period;
  const when = new Date(`${period}-01T00:00:00Z`);
  return Number.isNaN(when.getTime()) ? period : MONTH_FORMAT.format(when);
}

function onLabel(date: string | null | undefined): string {
  if (!date) return "";
  const when = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(when.getTime()) ? "" : ` (${DAY_FORMAT.format(when)})`;
}

function withDate(
  value: number | null | undefined,
  digits: number,
  on?: string | null
): string {
  return typeof value === "number"
    ? `${value.toFixed(digits)}${onLabel(on)}`
    : NOT_REPORTED;
}

function count(value: number | null | undefined): string {
  return typeof value === "number" ? String(value) : NOT_REPORTED;
}

function fixed(value: number | null | undefined): string {
  return typeof value === "number" ? value.toFixed(1) : NOT_REPORTED;
}

export function climateIndexRow(
  label: string,
  indices: ClimateIndices
): string[] {
  return [
    label,
    withDate(indices.txx, 1, indices.txx_on),
    withDate(indices.tnn, 1, indices.tnn_on),
    withDate(indices.rx1day, 1, indices.rx1day_on),
    count(indices.r10mm),
    count(indices.cdd),
    count(indices.cwd),
    count(indices.r20mm),
    fixed(indices.prcptot),
    fixed(indices.sdii),
    fixed(indices.rx5day),
    count(indices.txge30),
    count(indices.txge35),
    fixed(indices.tmm),
  ];
}

/** One row per month, then the year. */
export function climateIndexRows(data: ClimateIndicesYear): string[][] {
  return [
    ...data.months.map((month) =>
      climateIndexRow(periodLabel(month.period), month)
    ),
    climateIndexRow(`Year ${data.year}`, data.annual),
  ];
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
 * Grenada climate indices (13 of the Climpact list that need no baseline period) from the
 * eRegister, per month and for the year (#992). The year picker is a plain GET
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
    </section>
  );
}

function Body({ data }: { data: ClimateIndicesYear }) {
  return (
    <>
      <p className="text-body leading-body text-gm-text-secondary">
        Calculated from the daily register at the airport station. TXx is the
        highest daily maximum and TNn the lowest daily minimum (°C); Rx1day is
        the highest one-day rainfall (mm); R10mm counts days with 10 mm or more;
        CDD and CWD are the longest runs of dry and wet days. R20mm counts days
        with 20 mm or more. Wet days are days with 1 mm or more: PRCPTOT is the
        rain total on wet days (mm), SDII the average rain on a wet day (mm),
        and Rx5day the most rain in five days in a row (mm). TXge30 and TXge35
        count days with a daily maximum of 30 °C or more and 35 °C or more, and
        TMm is the average of the daily mean temperature (°C). A dash means the
        figure was not reported, not zero.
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
      <InfoTable
        caption={`Climate indices by month, ${data.year}, with the year as the last row`}
        headers={[
          "Period",
          "TXx (°C)",
          "TNn (°C)",
          "Rx1day (mm)",
          "R10mm (days)",
          "CDD (days)",
          "CWD (days)",
          "R20mm (days)",
          "PRCPTOT (mm)",
          "SDII (mm per wet day)",
          "Rx5day (mm)",
          "TXge30 (days)",
          "TXge35 (days)",
          "TMm (°C)",
        ]}
        monoColumns={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]}
        rows={climateIndexRows(data)}
      />
    </>
  );
}
