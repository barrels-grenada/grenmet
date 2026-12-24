import { DayPanel } from "@/components/home/day-panel";
import type { TodayLink } from "@/components/home/hero-card";
import { DayCard, NowCard, shortDate } from "@/components/home/hero-card";
import { ByTab, HeroSelectionProvider } from "@/components/home/hero-selection";
import { NowPanel } from "@/components/home/now-card";
import type { StripDay } from "@/components/home/sky-day-strip";
import { isTonight, SkyDayStrip } from "@/components/home/sky-day-strip";
import { UnitsToggle } from "@/components/units-toggle";
import { clock12, relativeDay } from "@/lib/clock";
import {
  isOtherGrenadaDay,
  localDay,
  localTime,
  localWeekday,
} from "@/lib/current-conditions";
import type { WeatherSnapshot } from "@/lib/forecast-data";
import { getForecastDays } from "@/lib/forecast-days";
import { UNAVAILABLE_SOURCE } from "@/lib/forecast-selection";
import { isStale } from "@/lib/freshness";
import { isIssued, skyFromWords } from "@/lib/hero-readings";
import type { SiteLocation } from "@/lib/locations";
import { defaultLocation, locationHref } from "@/lib/locations";

/** "Maurice Bishop International (MBIA)" → "MBIA". */
const STATION_CODE = /^.*\((.+)\)$/u;

/**
 * Bold sky hero. One card on top for the selected tab (Now: what is measured
 * at the station; a day: its forecast), the tabs (Now, then each forecast
 * day), and the selected tab's details. Phones stack them; wider screens put
 * the card on the left and the tabs over the details on the right. Phones keep
 * one height on every tab so switching never jumps; wider screens are as short
 * as the selected tab's content. The gradient is the only one on the site;
 * small text always sits on `bg-gm-scrim` (the gradient's light stop is under
 * AA for small type).
 */
/** "5 p.m.", or "5:30 p.m.": the site's one clock, short enough for a tab. */
function stripClock(iso: string): string {
  return clock12(localTime(iso)).replace(":00 ", " ");
}

/**
 * The first tab's label and time. A reading older than two hours says
 * "Last" over its time (or its weekday from an earlier day), never "Now"
 * (owner, 29 Oct 2026).
 */
function stripTime(
  observedAt: string | null,
  now?: Date
): { label: "Now" | "Last"; time: string | null } {
  if (!observedAt) return { label: "Now", time: null };
  if (!isStale(observedAt, now)) {
    return { label: "Now", time: stripClock(observedAt) };
  }
  return {
    label: "Last",
    // An old reading shows its full short date ("Sun 1 Nov"), not just the
    // weekday, so a reading from weeks ago is not mistaken for today's.
    time: isOtherGrenadaDay(observedAt, now)
      ? `${localWeekday(observedAt)} ${localDay(observedAt)}`
      : stripClock(observedAt),
  };
}

/**
 * Why today's tab is empty, in one line under the strip: the forecast is not
 * out yet (with when the last one was issued), or the feed is down. Null when
 * today's forecast is issued.
 */
export function todayStatusLine(
  weather: Pick<WeatherSnapshot, "days" | "lastIssuedAt">
): string | null {
  const today = weather.days[0];
  if (!today || isIssued(today)) return null;
  if (today.source === UNAVAILABLE_SOURCE) {
    return "Today’s forecast cannot be retrieved right now.";
  }
  const last = weather.lastIssuedAt
    ? `${localDay(weather.lastIssuedAt)}, ${clock12(localTime(weather.lastIssuedAt))} AST`
    : "not known";
  return `Today’s forecast has not been issued yet. Last issued: ${last}`;
}

/**
 * The link under the Now card: today's forecast with its high, or after the
 * evening forecast, tonight with its low (owner, 10 Nov 2026). None without an
 * issued first day. Before the 07:00 issue the first day can be yesterday: it
 * then goes by its date, never as today.
 */
export function todayLink(
  today: StripDay | undefined,
  issued: boolean,
  now?: Date
): TodayLink | undefined {
  if (!(today && issued)) return undefined;
  const base = { href: today.href, sky: today.condition, slug: today.slug };
  if (today.tonight && today.low !== null) {
    return { ...base, low: today.low, tonight: true };
  }
  if (today.high === null) return undefined;
  const dayName =
    relativeDay(today.slug, now) === "Today"
      ? undefined
      : shortDate(today.slug);
  return { ...base, dayName, high: today.high };
}

export function SkyHero({
  children,
  location = defaultLocation(),
  now,
  selected,
  switcher,
  weather,
}: {
  /** Extra hero rows under the panels. */
  children?: React.ReactNode;
  location?: SiteLocation;
  /** Clock for the stale-reading line; defaults to the render time. */
  now?: Date;
  /** `YYYY-MM-DD` of the day in the panel, or `today`; Now when omitted. */
  selected?: string;
  /** Location switcher; rendered only when more than one place is enabled. */
  switcher?: React.ReactNode;
  weather: WeatherSnapshot;
}) {
  const days: StripDay[] = getForecastDays(weather.baseDate, weather.days).map(
    (day) => ({ ...day, href: day.path, tonight: isTonight(day) })
  );
  const wanted = selected === "today" ? days[0]?.slug : selected;
  const index = days.findIndex((day) => day.slug === wanted);
  // A place without a station has nothing measured now: no Now tab, and today's
  // forecast is what its page opens on.
  const hasNow = location.station !== null;
  const tab = days[index]?.slug ?? (hasNow ? "now" : days[0]?.slug) ?? "now";
  const station = location.station?.replace(STATION_CODE, "$1") ?? null;
  const nowHref = locationHref(location, "/");
  const current = weather.current;
  const today = days[0];
  const status = todayStatusLine(weather);

  // Every tab's content is rendered up front so switching tabs needs no server trip.
  const cards: Record<string, React.ReactNode> = {};
  const panels: Record<string, React.ReactNode> = {};
  if (hasNow) {
    cards.now = (
      <NowCard
        current={current}
        fallbackTemperature={weather.observation?.temperature ?? null}
        now={now}
        station={station}
        today={todayLink(today, Boolean(weather.days[0]), now)}
      />
    );
    panels.now = <NowPanel weather={weather} />;
  }
  days.forEach((day, dayIndex) => {
    const issued = weather.days[dayIndex];
    if (!issued) return;
    cards[day.slug] = (
      <DayCard
        condition={day.condition}
        day={issued}
        issuedAt={day.isToday ? (weather.todayIssuedAt ?? null) : undefined}
        now={now}
        tonight={day.tonight}
      />
    );
    panels[day.slug] = (
      <DayPanel
        day={issued}
        note={location.isDefault ? undefined : weather.label}
      />
    );
  });

  return (
    <HeroSelectionProvider initial={tab}>
      <section
        aria-labelledby="sky-hero-title"
        className="bg-gm-gradient-sky text-gm-text-inverse"
      >
        <div className="ui-column grid grid-cols-1 gap-2 pt-2 pb-2 sm:pt-2 sm:pb-4 lg:gap-3 lg:pt-3 lg:pb-6">
          {/* The place is shown in the card; the heading is for screen readers. */}
          <h1 className="sr-only" id="sky-hero-title">
            {station
              ? `${location.name} weather, ${station}`
              : `${location.name} weather`}
          </h1>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 sm:gap-y-1">
            {/* Brand line: large bold type, readable on the gradient. */}
            <p className="font-gm-heading text-heading-md leading-heading-md font-bold tracking-wide uppercase">
              Your spice weather
            </p>
            {switcher}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-cols-[25rem_minmax(0,1fr)] lg:gap-3">
            <div className="rounded-gm-card bg-gm-scrim relative px-4 py-3 sm:py-3">
              {/* Units switch sits in the card's top corner on every tab: it
                  is the card header's control, not part of the day's words. On
                  phones it lies over the corner, so it takes no row. */}
              <div className="absolute top-0.5 right-1 sm:static sm:-mt-2 sm:-mr-2 sm:flex sm:justify-end">
                <UnitsToggle />
              </div>
              <ByTab panels={cards} />
            </div>
            <div className="grid min-w-0 content-start gap-2 lg:gap-3">
              <SkyDayStrip
                days={days}
                now={
                  hasNow
                    ? {
                        href: nowHref,
                        sky: skyFromWords(
                          current?.weather ??
                            current?.extra.find((t) => t.label === "Cloud")
                              ?.value ??
                            null
                        ),
                        temperature:
                          current?.temperature ??
                          weather.observation?.temperature ??
                          null,
                        ...stripTime(current?.observedAt ?? null, now),
                      }
                    : null
                }
              />
              {status && (
                <p
                  className="rounded-gm-card bg-gm-scrim text-body-sm leading-body-sm px-4 py-2"
                  role="status"
                >
                  {status}
                </p>
              )}
              <ByTab panels={panels} />
            </div>
          </div>

          {children}
        </div>
      </section>
    </HeroSelectionProvider>
  );
}
