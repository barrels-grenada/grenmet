import type {
  LAND_FORECAST_KINDS,
  ProductValues,
} from "@barrelsgd/gms/products";
import { isRainChanceNotGiven } from "@barrelsgd/gms/products";
import Link from "next/link";
import { InfoTable } from "@/components/pages/info-table";
import { PageSection } from "@/components/pages/page-section";
import { clock12, wallDateLabel } from "@/lib/clock";
import { watchWhenIssued } from "@/lib/weather-pages";

/** A clock time that does not say a.m. or p.m. itself. */
const BARE_TIME = /\b\d{1,2}:\d{2}\b(?!\s*[ap]\.?m)/giu;
const HEADINGS = {
  morning: "Today and tonight",
  midday: "This afternoon and tonight",
  evening: "Tonight",
};

/** "Tonight, Sunday 27 December": an issue stays open for days, so "tonight" needs its day. */
function headingFor(kind: keyof typeof HEADINGS, issuedAt?: string): string {
  const day = wallDateLabel(issuedAt ?? "", "withinYear");
  return day ? `${HEADINGS[kind]}, ${day}` : HEADINGS[kind];
}

// This is the issued copy. Keep the original precision, units and wording. The space
// before the unit does not break, so a narrow cell keeps "31.5 °C" on one line.
function temperature(value?: string) {
  return value?.trim() ? `${value}\u00a0°C` : undefined;
}

/** "05:18 and 17:32" as "5:18 a.m. and 5:32 p.m."; other words stay as typed. */
function clockTimes(value?: string, afternoon = false) {
  return value?.replace(BARE_TIME, (time) => clock12(time, { afternoon }));
}

/** What the top of the report does not say already (`reportSummary`). */
function ForecastFacts({ values }: { values: ProductValues }) {
  const facts = [
    // Midday forecasts only: the reading at noon, before what is expected.
    ["Midday temperature at MBIA", temperature(values.observedTemperature)],
    ["Sea", values.seaState],
    ["High tides", clockTimes(values.highTides)],
    ["Low tides", clockTimes(values.lowTides)],
    // Morning issues since December 2026 hold the next two; older ones the last two.
    ["Sunset today", clockTimes(values.sunsetToday, true)],
    ["Sunrise tomorrow", clockTimes(values.sunriseTomorrow)],
    ["Sunrise", clockTimes(values.sunrise)],
    ["Sunset", clockTimes(values.sunset, true)],
  ].filter(([, value]) => value?.trim());
  if (!facts.length) return null;
  return (
    <dl className="text-body leading-body mt-4 grid max-w-3xl gap-y-2 tabular-nums">
      {facts.map(([label, value]) => (
        <div
          className="grid grid-cols-[7rem_1fr] gap-x-3 sm:grid-cols-[12rem_1fr]"
          key={label}
        >
          <dt className="text-gm-heading font-semibold">{label}</dt>
          <dd className="whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function NextDays({ values }: { values: ProductValues }) {
  const rows = ["day1", "day2", "day3", "day4"].flatMap((prefix) => {
    const date = values[`${prefix}Date`];
    if (!date?.trim()) return [];
    const cells = [
      wallDateLabel(date, "day").replaceAll(" ", "\u00a0") || date,
      values[`${prefix}Weather`],
      temperature(values[`${prefix}Max`]),
      temperature(values[`${prefix}Min`]),
      values[`${prefix}Wind`],
      values[`${prefix}SeaState`],
      isRainChanceNotGiven(`${prefix}RainChance`, values[`${prefix}RainChance`])
        ? ""
        : values[`${prefix}RainChance`],
    ];
    return [cells.map((cell) => (cell?.trim() ? cell : "—"))];
  });
  if (!rows.length) return null;
  return (
    <PageSection heading="The next days">
      <InfoTable
        caption="Daily forecast"
        headers={[
          "Day",
          "Weather",
          "High",
          "Low",
          "Wind",
          "Sea",
          "Chance of rain",
        ]}
        rows={rows}
      />
    </PageSection>
  );
}

export function ForecastReading({
  kind,
  values,
}: {
  kind: (typeof LAND_FORECAST_KINDS)[number];
  values: ProductValues;
}) {
  const watch = watchWhenIssued(values);
  return (
    <div className="tabular-nums">
      <PageSection heading={headingFor(kind, values.issuedAt)}>
        <ForecastFacts values={values} />
      </PageSection>
      <NextDays values={values} />
      {watch.length > 0 && (
        <PageSection heading="What to watch when this was issued">
          <ul className="text-body-base leading-body-base max-w-prose list-disc space-y-1 pl-5">
            {watch.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </PageSection>
      )}
      {/* An issue stays open for days: a warning can start after it. */}
      <p className="text-body-base leading-body-base mb-8 lg:mb-12">
        <Link className="text-gm-blue-ink underline" href="/alerts">
          Alerts and warnings in effect now
        </Link>
      </p>
      {values.word?.trim() && values.definition?.trim() && (
        <PageSection heading="Word of the day">
          <dl className="text-body-base leading-body-base max-w-prose">
            <dt className="text-gm-heading font-semibold">{values.word}</dt>
            <dd className="whitespace-pre-wrap">{values.definition}</dd>
          </dl>
        </PageSection>
      )}
    </div>
  );
}
