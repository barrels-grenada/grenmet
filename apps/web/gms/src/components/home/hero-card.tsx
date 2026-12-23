import type { ReactNode } from "react";
import { FreshnessNotice } from "@/components/freshness-notice";
import { TabLink } from "@/components/home/hero-selection";
import { Measure, Temperature } from "@/components/measure";
import { clock12 } from "@/lib/clock";
import type { CurrentConditions } from "@/lib/current-conditions";
import {
  isOtherGrenadaDay,
  localDay,
  localTime,
  localWeekday,
  PROVISIONAL,
} from "@/lib/current-conditions";
import { feelsLike } from "@/lib/feels-like";
import type { Condition, ForecastDayData } from "@/lib/forecast-data";
import { ageMs, isStale, staleAgeWords, validityNote } from "@/lib/freshness";
import { isIssued, rainChance } from "@/lib/hero-readings";
import type { Measure as MeasureValue } from "@/lib/units";
import type { ForecastCondition } from "@/lib/weather-icons";
import { WEATHER_CONDITION_LABEL } from "@/lib/weather-icons";

const byLabel = (tiles: Condition[], label: RegExp) =>
  tiles.find((tile) => label.test(tile.label));

const WIND = /^wind$/iu;
const GUSTS = /^gusts/iu;
const CLOUD = /^cloud$/iu;
const HIGHEST = /^highest today/iu;
const LOWEST = /^lowest today/iu;
const WIND_SPEED = /^wind speed|^wind$/iu;
const WIND_DIRECTION = /^wind direction/iu;
const WEATHER_TYPE = /^weather type/iu;

/** A figure in both unit systems, or its plain text when it has no numbers. */
function Figure({ tile }: { tile: Condition }) {
  return tile.measure ? <Measure measure={tile.measure} /> : tile.value;
}

/** "Wind ESE 28 km/h, gusts 45 km/h": the gusts only when recorded or issued. */
function WindLine({
  gusts,
  prefix,
  wind,
}: {
  gusts?: Condition;
  prefix?: string;
  wind?: Condition;
}) {
  if (!wind) return null;
  const measure: MeasureValue | undefined = wind.measure && {
    ...wind.measure,
    prefix: prefix ?? wind.measure.prefix,
  };
  return (
    <>
      Wind{" "}
      {measure ? (
        <Measure measure={measure} />
      ) : (
        [prefix?.trim(), wind.value].filter(Boolean).join(" ")
      )}
      {gusts && (
        <>
          , gusts <Figure tile={gusts} />
        </>
      )}
    </>
  );
}

/**
 * The hero's top card, one layout for Now and every forecast day so a tab
 * change only swaps the words: a small label, the big temperature with a
 * figure either side, the sky in words, one line of wind, then the
 * forecaster's sentence or a link. Missing items are left out (owner, 29 Oct
 * 2026), never shown as a dash.
 */
function HeroCard({
  footer,
  label,
  left,
  line,
  note,
  right,
  sky,
  temperature,
}: {
  footer?: ReactNode;
  label: ReactNode;
  left?: ReactNode;
  line?: ReactNode;
  /** A caution about the figures, under the line. */
  note?: ReactNode;
  right?: ReactNode;
  sky?: ReactNode;
  temperature: ReactNode;
}) {
  return (
    <section
      aria-label="Weather summary"
      className="flex h-full flex-col items-center justify-center gap-0.5 text-center"
    >
      <p className="text-body-sm text-gm-text-inverse/80 leading-body-sm font-bold">
        {label}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-x-3.5 gap-y-0.5 lg:gap-x-5">
        <span className="text-body-lg leading-body-lg min-w-12 text-right font-bold tabular-nums">
          {left}
        </span>
        <p className="font-gm-display text-gm-numeral-hero font-semibold tabular-nums">
          {temperature}
        </p>
        <span className="text-body-lg leading-body-lg min-w-12 text-left font-bold tabular-nums">
          {right}
        </span>
      </div>
      {sky && <p className="text-body-lg leading-body-lg">{sky}</p>}
      {line && (
        <p className="text-body-sm text-gm-text-inverse/90 leading-body-sm">
          {line}
        </p>
      )}
      {note && (
        <p className="text-body-sm text-gm-text-inverse/90 leading-body-sm text-balance">
          {note}
        </p>
      )}
      {footer}
    </section>
  );
}

/** "▼ 26°" with the meaning spoken to screen readers. */
function Extreme({
  arrow,
  measure,
  spoken,
}: {
  arrow: "▲" | "▼";
  measure?: MeasureValue;
  spoken: string;
}) {
  if (!measure) return null;
  return (
    <>
      <span aria-hidden="true">{arrow} </span>
      <Measure measure={{ ...measure, bare: true, places: 0 }} />
      <span className="sr-only"> {spoken}</span>
    </>
  );
}

/** "The highest so far is provisional": which side figure is not approved yet. */
function provisionalNote(lowest?: Condition, highest?: Condition) {
  const waiting = [
    lowest?.detail === PROVISIONAL && "lowest",
    highest?.detail === PROVISIONAL && "highest",
  ].filter(Boolean);
  if (waiting.length === 0) return;
  return `The ${waiting.join(" and ")} so far ${waiting.length > 1 ? "are" : "is"} provisional`;
}

/** "Highest today: first reading at 14:00", for a side figure that is still to come. */
function dueNote(lowest?: Condition, highest?: Condition) {
  const due = [lowest, highest].filter((tile) => tile && !tile.measure);
  if (due.length === 0) return;
  return due.map((tile) => `${tile?.label}: ${tile?.value}`).join(" · ");
}

/** "Lowest and highest are for 9 Nov": just after midnight the newest reading is of the day that ended. */
function dayNote(day: string, lowest?: Condition, highest?: Condition) {
  if (lowest?.measure && highest?.measure) {
    return `Lowest and highest are for ${day}`;
  }
  if (lowest?.measure) return `Lowest is for ${day}`;
  return highest?.measure ? `Highest is for ${day}` : null;
}

/**
 * The line of cautions about the lowest and highest. An old reading has its date
 * in the card's first line and says nothing about what is still to come today.
 */
function extremesNote(
  { lowest, highest }: { lowest?: Condition; highest?: Condition },
  otherDay: string | null,
  outOfDate: boolean
) {
  const timely = outOfDate
    ? []
    : [
        otherDay
          ? dayNote(otherDay, lowest, highest)
          : dueNote(lowest, highest),
      ];
  return [...timely, provisionalNote(lowest, highest)]
    .filter(Boolean)
    .join(" · ");
}

/** The day the Now card's link points to: today's forecast tab. */
export interface TodayLink {
  /** "Thu 31 Dec" when the first day is not today (before the 07:00 issue). */
  dayName?: string;
  high?: number | null;
  href: string;
  /** Tonight's minimum, shown instead of the high after the evening forecast. */
  low?: number | null;
  /** Null when the forecast names no sky: the figure stands alone. */
  sky: ForecastCondition | null;
  slug: string;
  tonight?: boolean;
}

/**
 * The link under the Now card: "Today's forecast: …, high …", or after the
 * evening forecast "Tonight: …, low …" (owner, 10 Nov 2026). A first day that is
 * no longer today is named by its date.
 */
function ForecastLink({ today }: { today: TodayLink }) {
  const figure = today.tonight
    ? { word: "low", value: today.low }
    : { word: "high", value: today.high };
  const name = today.tonight
    ? "Tonight"
    : (today.dayName ?? "Today's forecast");
  return (
    <TabLink
      className="bg-gm-text-inverse/12 text-body-sm leading-body-sm hover:bg-gm-text-inverse/20 focus-visible:ring-gm-lime mt-2 rounded-full px-3.5 py-2 font-bold outline-none focus-visible:ring-2"
      currentClassName=""
      data-analytics-day="today"
      data-analytics-event="forecast_tab_selected"
      href={today.href}
      idleClassName=""
      slug={today.slug}
    >
      {name}: {today.sky && WEATHER_CONDITION_LABEL[today.sky]}
      {figure.value != null && (
        <>
          {today.sky && ", "}
          {figure.word} <Temperature showUnit value={figure.value} />
        </>
      )}{" "}
      <span aria-hidden="true">→</span>
    </TabLink>
  );
}

/**
 * The Now card's first line. A fresh reading just says Now; an old one (over
 * two hours, `isStale`) says when it was taken, never passing for current.
 */
function nowLabel(
  current: CurrentConditions | null,
  station: string | null,
  fallbackTemperature: number | null,
  now?: Date
): string {
  // A place without a station never shows a reading; the national forecast
  // in the day tabs is its only weather.
  if (station === null) return "No observing station here";
  if (current && isStale(current.observedAt, now)) {
    const time = clock12(localTime(current.observedAt));
    const when = isOtherGrenadaDay(current.observedAt, now)
      ? `${localDay(current.observedAt)}, ${time}`
      : time;
    return `Last observed ${when} · ${station}`;
  }
  if (!current) {
    return fallbackTemperature === null
      ? `No current observation · ${station}`
      : `Midday reading · ${station}`;
  }
  return `Now · ${station}`;
}

/**
 * "Out of date · 3 hours old": the badge on a reading older than two hours. Its
 * fill is the scrim and its text full white, so it clears 4.5:1 on every sky
 * stop (11.8:1 on the lightest, the lowest; a 20% white fill gave 3.7:1).
 */
function OutOfDateBadge({ age }: { age: string | null }) {
  return (
    <span className="bg-gm-scrim text-gm-text-inverse text-caption leading-caption ms-2 inline-block rounded-full px-2 py-0.5 font-bold whitespace-nowrap">
      Out of date{age ? ` · ${age} old` : ""}
    </span>
  );
}

/**
 * Now: what is measured at the station. The temperature with the day's lowest
 * and highest so far either side (once they have been read), the sky (observer's words, else the cloud
 * amount), feels like and wind with gusts, and a link to today's forecast.
 */
export function NowCard({
  current,
  fallbackTemperature,
  now,
  station,
  today,
}: {
  current: CurrentConditions | null;
  /** Clock for the stale-reading label; defaults to the render time. */
  now?: Date;
  /** The midday product's temperature when there is no register reading. */
  fallbackTemperature: number | null;
  /** Observing station name; null when the place has none (no reading then). */
  station: string | null;
  today?: TodayLink;
}) {
  const tiles = current ? [...current.primary, ...current.extra] : [];
  const temperature = current?.temperature ?? fallbackTemperature;
  const sky = current?.weather ?? byLabel(tiles, CLOUD)?.value ?? undefined;
  const wind = byLabel(tiles, WIND);
  const lowest = byLabel(tiles, LOWEST);
  const highest = byLabel(tiles, HIGHEST);
  // The day of the lowest and highest: today only for a reading of today.
  const otherDay =
    current && isOtherGrenadaDay(current.observedAt, now)
      ? localDay(current.observedAt)
      : null;
  const readingDay = otherDay ? `on ${otherDay}` : "today";
  const feels =
    current?.temperature == null
      ? null
      : feelsLike(current.temperature, current.humidity);
  const label = nowLabel(current, station, fallbackTemperature, now);
  // A reading older than two hours is out of date: its number is greyed and a
  // badge gives its age, so it never reads as the current temperature.
  const reading = station !== null && current ? current : null;
  const outOfDate = reading !== null && isStale(reading.observedAt, now);
  const age =
    reading && outOfDate ? staleAgeWords(reading.observedAt, now) : null;
  return (
    <HeroCard
      footer={today && <ForecastLink today={today} />}
      label={
        outOfDate ? (
          <>
            {label}
            <OutOfDateBadge age={age} />
          </>
        ) : (
          label
        )
      }
      left={
        <Extreme
          arrow="▼"
          measure={lowest?.measure}
          spoken={`lowest so far ${readingDay}`}
        />
      }
      line={
        (feels !== null || wind) && (
          <>
            {feels !== null && (
              <>
                Feels like <Temperature showUnit value={feels} />
              </>
            )}
            {feels !== null && wind && " · "}
            <WindLine gusts={byLabel(tiles, GUSTS)} wind={wind} />
          </>
        )
      }
      note={extremesNote({ lowest, highest }, otherDay, outOfDate)}
      right={
        <Extreme
          arrow="▲"
          measure={highest?.measure}
          spoken={`highest so far ${readingDay}`}
        />
      }
      sky={sky}
      temperature={
        outOfDate ? (
          <span className="text-gm-text-inverse/70">
            <Temperature showUnit value={temperature} />
          </span>
        ) : (
          <Temperature showUnit value={temperature} />
        )
      }
    />
  );
}

/** "Thu 29 Oct" for a forecast card's label. */
export function shortDate(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    weekday: "short",
  });
}

/**
 * When today's forecast was issued, always with its day, in Grenada time. An
 * issue from another day, or one without a readable time, stands on the scrim
 * in full white, so an older forecast never passes for today's.
 */
function IssueLine({ issuedAt, now }: { issuedAt: string | null; now: Date }) {
  const mark =
    "bg-gm-scrim text-gm-text-inverse mx-auto block w-fit rounded-full px-2 py-0.5";
  if (issuedAt === null || ageMs(issuedAt, now) === null) {
    return <span className={mark}>Issue time not supplied</span>;
  }
  return (
    <time
      className={isOtherGrenadaDay(issuedAt, now) ? mark : "block"}
      dateTime={issuedAt}
    >
      Issued {localWeekday(issuedAt)} {localDay(issuedAt)},{" "}
      {clock12(localTime(issuedAt))} AST
    </time>
  );
}

/**
 * A forecast day: the date, on today the time of issue, the low, the high and
 * the chance of rain, the sky as forecast, wind with gusts, then the
 * forecaster's sentence for the day. A forecast past its valid-to time keeps
 * its words and says it has expired, with the next issue's time
 * (`validityNote`).
 */
export function DayCard({
  condition,
  day,
  issuedAt,
  now = new Date(),
  tonight = false,
}: {
  condition: ForecastCondition | null;
  day: ForecastDayData;
  /** Today's issue time, null when the feed gives none; omitted on other days. */
  issuedAt?: string | null;
  /** Clock for the validity check; defaults to the render time. */
  now?: Date;
  /** Today after the evening forecast: "Tonight" with the low as the number. */
  tonight?: boolean;
}) {
  const label = tonight ? "Tonight" : shortDate(day.date);
  if (!isIssued(day)) {
    return (
      <HeroCard
        label={label}
        sky={<span className="text-gm-text-inverse/70">No forecast yet</span>}
        temperature="—"
      />
    );
  }
  const c = day.conditions;
  const direction = byLabel(c, WIND_DIRECTION)?.value;
  const rain = rainChance(day);
  const expiry = validityNote(day.validTo, now, { forecast: true });
  return (
    <HeroCard
      footer={
        <>
          {day.summary && (
            <p className="text-body-base leading-body-base mt-1.5 max-w-sm font-bold text-balance">
              {day.summary}
            </p>
          )}
          {expiry && <FreshnessNotice message={expiry} tone="sky" />}
        </>
      }
      label={
        <>
          {label}
          {issuedAt !== undefined && (
            <IssueLine issuedAt={issuedAt} now={now} />
          )}
        </>
      }
      left={
        !tonight &&
        day.low !== null && (
          <>
            <span aria-hidden="true">▼ </span>
            <Temperature showUnit value={day.low} />
            <span className="sr-only"> lowest</span>
          </>
        )
      }
      line={
        <WindLine
          gusts={byLabel(c, GUSTS)}
          prefix={direction ? `${direction} ` : undefined}
          wind={byLabel(c, WIND_SPEED)}
        />
      }
      right={rain && <>Rain: {rain}</>}
      sky={
        byLabel(c, WEATHER_TYPE)?.value ??
        (condition && WEATHER_CONDITION_LABEL[condition])
      }
      temperature={
        tonight ? (
          <>
            <Temperature showUnit value={day.low} />
            <span className="sr-only"> lowest tonight</span>
          </>
        ) : (
          <>
            <Temperature showUnit value={day.high} />
            {day.high !== null && <span className="sr-only"> highest</span>}
          </>
        )
      }
    />
  );
}
