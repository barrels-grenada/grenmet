import type { SectorKey } from "@barrelsgd/gms/sectors";
import { SECTORS } from "@barrelsgd/gms/sectors";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRightIcon,
  CarIcon,
  DropletIcon,
  HeartPulseIcon,
  PalmtreeIcon,
  PlaneIcon,
  ShipIcon,
  SproutIcon,
  SunIcon,
  ThermometerIcon,
  WindIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { CardPictureArea } from "@/components/home/card-picture";
import {
  DESK_CARD_ITEM,
  HOME_CARD,
  HomeSection,
} from "@/components/home/home-section";
import { StatFigure } from "@/components/home/stat-figure";
import { WhileKnown } from "@/components/in-force";
import type { SignTone } from "@/components/sign-tile";
import { SIGN_TONE, SignTile } from "@/components/sign-tile";
import { fetchHomeContent, isSectionHidden, sectionWords } from "@/lib/cms";
import { hasForecastInForce } from "@/lib/desk-feed";
import type { MonthGroupKey } from "@/lib/month-summary";
import { dataMonth, monthStats } from "@/lib/month-summary";
import {
  fetchMonthSummary,
  fetchPublishedProducts,
  fetchSectorOutlook,
} from "@/lib/products";
import type { Level, SectorTile } from "@/lib/sector-outlook";
import {
  buildSectorTiles,
  formatOutlookAsOf,
  LEVELS,
  weekSummary,
} from "@/lib/sector-outlook";
import { STOCK_PICTURES } from "@/lib/stock-pictures";
import { cn } from "@/lib/utils";

/*
 * Owner rule (18 Oct 2026): the public site never shows invented or sample
 * figures. The sector card ("Plan your week") shows only GMS alerts and CAP
 * warnings from GMS admin; Grenada in data is live from the MBIA register month summary. Either
 * says so when its feed is unavailable, never a sample or an all-clear.
 */

/** The sector tiles: icon and the service page each one links to. */
const SECTOR_TILES: Record<
  SectorKey,
  { Icon: LucideIcon; href: string; tone: SignTone }
> = {
  tourism: { Icon: PalmtreeIcon, href: "/services/tourism", tone: "sun" },
  marine: { Icon: ShipIcon, href: "/marine", tone: "sea" },
  aviation: { Icon: PlaneIcon, href: "/services/aviation", tone: "air" },
  agriculture: {
    Icon: SproutIcon,
    href: "/services/agriculture",
    tone: "base",
  },
  health: { Icon: HeartPulseIcon, href: "/services/health", tone: "rain" },
  "roads-transport": {
    Icon: CarIcon,
    href: "/services/roads-transport",
    tone: "base",
  },
};

/** The card's name and subtitle; the full page uses the same words. */
export const SECTOR_CARD_WORDS = {
  title: "Plan your week",
  subtitle: "What it means for you",
} as const;

/**
 * A sector tile's state for screen readers and its word under the icon. A
 * level is written under the icon too, never colour alone. A quiet sector
 * shows no word: the card's sentence already says so, and six "None" labels
 * read as missing data (owner, 10 Nov 2026). An unread feed shows a dash.
 */
export function sectorStatus(
  peak: Level | null | undefined,
  read: boolean
): { state: string; word: string } {
  if (peak)
    return { state: `${LEVEL_WORD[peak]} level`, word: LEVEL_WORD[peak] };
  return read
    ? { state: "nothing this week", word: "" }
    : { state: "not available", word: "—" };
}

/** The full week page, linked from the card. */
export const PLAN_YOUR_WEEK_HREF = "/plan-your-week";

/** Loads the week's tiles; null when the feed cannot be read. */
async function loadWeek() {
  const outlook = await fetchSectorOutlook();
  const tiles = outlook ? buildSectorTiles(outlook, new Date()) : null;
  return { outlook, tiles };
}

/** True only when the whole week was read and no sector has a warning. */
export async function isWeekQuiet(): Promise<boolean> {
  const { outlook, tiles } = await loadWeek();
  return (
    tiles !== null &&
    outlook?.complete !== false &&
    tiles.every((tile) => !tile.peak)
  );
}

const isEmptyWeek = (tiles: SectorTile[] | null) =>
  tiles?.every((tile) => tile.items.length === 0) ?? false;

const WEEK_HEADLINE = "This week's alerts and warnings";

type Week = Awaited<ReturnType<typeof loadWeek>>;

/** The feed notices, said once for the whole week; never an invented all-clear. */
function WeekNotices({
  outlook,
  quiet = false,
  tiles,
}: Week & { quiet?: boolean }) {
  if (tiles && !quiet && outlook?.complete !== false) return null;
  return (
    <div className="flex flex-col gap-2" role="status">
      {quiet && (
        <p className="text-body-base text-gm-text-secondary leading-body-base">
          <WhileKnown>
            No alerts or warnings are published for any sector this week.
          </WhileKnown>
        </p>
      )}
      {!tiles && (
        <p className="text-body-sm leading-body-sm">
          Alerts for the week can&apos;t be loaded right now. See{" "}
          <Link
            className="text-gm-blue-ink font-semibold underline"
            href="/alerts"
          >
            alerts in effect
          </Link>
          .
        </p>
      )}
      {outlook && !outlook.complete && (
        <p className="text-body-sm text-gm-text-secondary leading-body-sm">
          Some alerts could not be read, so these lists may be incomplete. See{" "}
          <Link
            className="text-gm-blue-ink font-semibold underline"
            href="/alerts"
          >
            alerts in effect
          </Link>
          .
        </p>
      )}
    </div>
  );
}

/**
 * "Plan your week", a card in the From the Desk row shaped like the desk posts
 * (owner, 8 Nov 2026, after the Yr "Latest from the meteorologists" cards): a
 * GMS byline with the update time, one bold line and a short text written from
 * the week's GMS alerts and CAP warnings, the picture area, one row of the six
 * sector icons coloured by their highest level (all six always shown), and a
 * link to the full week. Everything comes from GMS admin; an unreachable feed
 * says so. The forecasts are the desk row's own read (cached per request). Editors can hide it with the `explore-today` switch. With
 * `header: false` the byline goes (the page section already names it).
 */
export async function SectorDeskCard({
  header = true,
}: {
  header?: boolean;
} = {}) {
  if (await isSectionHidden("explore-today")) return null;
  const [week, { cardPictures }, { products }] = await Promise.all([
    loadWeek(),
    fetchHomeContent(),
    fetchPublishedProducts(),
  ]);
  const { outlook, tiles } = week;
  const summary = tiles
    ? weekSummary(
        tiles,
        outlook?.complete !== false,
        hasForecastInForce(products)
      )
    : null;
  const quiet = summary !== null && isEmptyWeek(tiles);
  return (
    <li className={DESK_CARD_ITEM}>
      {/* The heading id is fixed: this card renders once per page. */}
      <article
        aria-labelledby="sector-card-title"
        className={cn(HOME_CARD, "flex h-full flex-col gap-2 sm:gap-3")}
      >
        {header && (
          <header className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="bg-gm-sky-ink text-body-sm text-gm-text-inverse leading-body-sm dark:text-gm-navy flex size-10 shrink-0 items-center justify-center rounded-full font-bold"
            >
              GMS
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="text-body text-gm-heading leading-body font-bold">
                {SECTOR_CARD_WORDS.title}
              </span>
              <span className="text-body-sm text-gm-text-secondary leading-body-sm">
                {SECTOR_CARD_WORDS.subtitle}
                {outlook && <> · Updated {formatOutlookAsOf(outlook.as_of)}</>}
              </span>
            </span>
          </header>
        )}
        <h3
          className="text-gm-heading text-heading-sm leading-heading-sm font-bold text-balance"
          id="sector-card-title"
        >
          <Link className="hover:underline" href={PLAN_YOUR_WEEK_HREF as Route}>
            {quiet ? (
              <WhileKnown over={WEEK_HEADLINE}>{summary?.headline}</WhileKnown>
            ) : (
              (summary?.headline ?? WEEK_HEADLINE)
            )}
          </Link>
        </h3>
        {summary?.text && (
          <p className="text-body-base leading-body-base max-sm:line-clamp-3">
            {quiet ? <WhileKnown>{summary.text}</WhileKnown> : summary.text}
          </p>
        )}
        <WeekNotices {...week} />
        {/* No product sits behind the week: the CMS picture, else a standard Grenada photo (owner, 10 Nov 2026). */}
        <CardPictureArea picture={cardPictures?.week ?? STOCK_PICTURES.week} />
        <ul aria-label="Sectors this week" className="grid grid-cols-6 gap-1.5">
          {SECTORS.map(({ value, label }) => {
            const { Icon, tone } = SECTOR_TILES[value];
            const peak = tiles?.find((tile) => tile.sector === value)?.peak;
            const complete = outlook?.complete === true;
            const { state, word } = sectorStatus(peak, complete);
            return (
              <li key={value}>
                <Link
                  className="flex flex-col items-center gap-1 hover:underline"
                  href={`${PLAN_YOUR_WEEK_HREF}#${value}` as Route}
                  title={peak ? `${label}: ${state}` : label}
                >
                  <span className="sr-only">
                    {label}:{" "}
                    {peak || !complete ? (
                      state
                    ) : (
                      <WhileKnown over="not known now">{state}</WhileKnown>
                    )}
                  </span>
                  <span
                    className={cn(
                      "flex aspect-square w-full items-center justify-center rounded-lg",
                      !peak && SIGN_TONE[tone]
                    )}
                    style={
                      peak
                        ? {
                            background: LEVEL_COLOUR[peak],
                            color: LEVEL_ICON[peak],
                          }
                        : undefined
                    }
                  >
                    <Icon aria-hidden="true" className="size-5" />
                  </span>
                  {word && (
                    <span
                      aria-hidden="true"
                      className="text-caption text-gm-text-secondary leading-caption"
                    >
                      {word}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
        <Link
          className="ui-tap text-body text-gm-blue-ink leading-body mt-auto flex w-fit items-center gap-1 font-semibold hover:underline"
          href={PLAN_YOUR_WEEK_HREF as Route}
        >
          See the whole week
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </Link>
      </article>
    </li>
  );
}

/**
 * The full week on its own page: every sector with its meter, its alerts and
 * warnings, when they apply and what to do. Each sector has an anchor the
 * card's icons link to.
 */
export async function SectorWeek() {
  const week = await loadWeek();
  const { outlook, tiles } = week;
  const complete = outlook?.complete === true;
  const quiet = complete && isEmptyWeek(tiles);
  return (
    <div className="flex flex-col gap-4">
      <WeekNotices {...week} quiet={quiet} />
      <ul className="divide-gm-border flex flex-col divide-y">
        {SECTORS.map(({ value, label }) => {
          const { Icon, href, tone } = SECTOR_TILES[value];
          const tile = tiles?.find((item) => item.sector === value);
          return (
            <li className="scroll-mt-24 py-4" id={value} key={value}>
              <section aria-label={label} className="flex flex-col gap-2">
                <Link
                  className="flex min-w-0 items-center gap-2 hover:underline"
                  href={href as Route}
                >
                  <SignTile Icon={Icon} tone={tone} />
                  <span className="ui-kicker text-gm-sky-ink">{label}</span>
                </Link>
                {tile?.peak ? <ImpactBar peak={tile.peak} /> : null}
                {tile && !tile.peak && complete ? (
                  <WhileKnown over={null}>
                    <ImpactBar peak={null} />
                  </WhileKnown>
                ) : null}
                {tile && (complete || tile.items.length > 0) ? (
                  <SectorItems tile={tile} />
                ) : null}
              </section>
            </li>
          );
        })}
      </ul>
      {outlook && (
        <p className="text-body-sm text-gm-text-secondary leading-body-sm">
          Updated {formatOutlookAsOf(outlook.as_of)}
        </p>
      )}
    </div>
  );
}

const LEVEL_WORD: Record<Level, string> = {
  green: "Green",
  yellow: "Yellow",
  orange: "Orange",
  red: "Red",
};

/** The level's colour, from the shared risk scale. */
const LEVEL_COLOUR: Record<Level, string> = {
  green: "var(--gm-risk-green)",
  yellow: "var(--gm-risk-yellow)",
  orange: "var(--gm-risk-amber)",
  red: "var(--gm-risk-red)",
};

/** Icon colour on each level: navy, except white on red, which navy fails (2.8:1). */
const LEVEL_ICON: Record<Level, string> = {
  green: "var(--gm-navy)",
  yellow: "var(--gm-navy)",
  orange: "var(--gm-navy)",
  red: "var(--gm-text-inverse)",
};

/** Sixteen blocks, one per cell of the 4 by 4 impact-based forecast matrix; each level fills a quarter. */
const BLOCKS = 16;
const BLOCK_KEYS = Array.from({ length: BLOCKS }, (_, i) => `block-${i}`);

/**
 * A level meter like a progress bar (owner, 29 Oct 2026): green fills a
 * quarter, yellow half, orange three quarters, red all of it, every filled
 * block in that level's colour. The level is the highest among the GMS alerts
 * and CAP warnings for the sector this week. With nothing published every
 * block stays grey: nothing is invented. The level is also written out, never
 * colour alone, and the meter is announced as a value out of four.
 */
function ImpactBar({ peak }: { peak: Level | null }) {
  const step = peak ? LEVELS.indexOf(peak) + 1 : 0;
  const filled = (step * BLOCKS) / LEVELS.length;
  return (
    <div className="flex flex-col gap-1">
      <meter
        aria-label={
          peak
            ? `Impact level ${LEVEL_WORD[peak]}, ${step} of 4`
            : "No impact level published"
        }
        className="sr-only"
        max={LEVELS.length}
        min={0}
        value={step}
      >
        {step} of {LEVELS.length}
      </meter>
      <div aria-hidden="true" className="flex gap-0.5">
        {BLOCK_KEYS.map((key, i) => (
          <span
            className={cn(
              "h-3 flex-1 rounded",
              i < filled ? "" : "bg-gm-border"
            )}
            key={key}
            style={
              i < filled && peak
                ? { background: LEVEL_COLOUR[peak] }
                : undefined
            }
          />
        ))}
      </div>
      {/* With nothing published, the sentence under the meter already says so. */}
      {peak && (
        <p className="text-caption text-gm-text-secondary leading-caption">
          Highest this week: {LEVEL_WORD[peak]}
        </p>
      )}
    </div>
  );
}

function SectorItems({ tile }: { tile: SectorTile }) {
  if (tile.items.length === 0) {
    return (
      <p className="text-body-sm text-gm-text-secondary leading-body-sm">
        <WhileKnown over="Not known now">Nothing this week</WhileKnown>
      </p>
    );
  }
  return (
    <>
      <ul className="flex flex-col gap-2">
        {tile.items.map((item) => (
          <li className="flex flex-col gap-0.5" key={item.id}>
            <p className="text-body-sm text-gm-heading leading-body-sm flex flex-wrap items-baseline gap-x-2 font-bold">
              {item.href ? (
                <Link className="hover:underline" href={item.href as Route}>
                  {item.title}
                </Link>
              ) : (
                item.title
              )}
              <span className="text-caption text-gm-text-secondary leading-caption font-normal">
                {item.allClear ? (
                  <WhileKnown over="All clear issued">{item.level}</WhileKnown>
                ) : (
                  item.level
                )}{" "}
                · {item.when}
              </span>
            </p>
            {item.everyone && (
              <p className="ui-kicker text-gm-sky-ink">Affects everyone</p>
            )}
            {item.summary && (
              <p className="text-body-sm leading-body-sm">{item.summary}</p>
            )}
            {item.advice && (
              <p className="text-body-sm leading-body-sm">
                <span className="font-semibold">What to do:</span> {item.advice}
              </p>
            )}
          </li>
        ))}
      </ul>
      {tile.more > 0 && (
        <Link
          className="text-body-sm text-gm-blue-ink leading-body-sm w-fit font-semibold underline"
          href="/alerts"
        >
          {tile.more} more in alerts
        </Link>
      )}
    </>
  );
}

const GROUP_SIGNS: Record<MonthGroupKey, { Icon: LucideIcon; tone: SignTone }> =
  {
    rain: { Icon: DropletIcon, tone: "rain" },
    temperature: { Icon: ThermometerIcon, tone: "sun" },
    wind: { Icon: WindIcon, tone: "air" },
    dry: { Icon: SunIcon, tone: "base" },
  };

/** The month's figures for a page of its own: a card per topic, or one line that says there are none. */
export async function MonthFigures() {
  const shown = dataMonth();
  const summary = await fetchMonthSummary(shown.month);
  const month = summary ? monthStats(summary, shown.previous) : null;
  return month ? (
    /* Phones: one short table, a line per topic, to read at a glance
           (owner, 23 Dec 2026). Wider: a card per topic with the details. */
    <ul className="max-sm:ui-card max-sm:divide-gm-border grid max-sm:divide-y sm:grid-cols-2 sm:gap-3 lg:grid-cols-4">
      {month.groups.map((group) => {
        const { Icon, tone } = GROUP_SIGNS[group.key];
        return (
          <li
            className={cn(
              "sm:ui-card grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 px-3 py-2",
              "sm:flex sm:flex-col sm:items-stretch sm:gap-3 sm:border sm:p-4 lg:p-5"
            )}
            key={group.key}
          >
            <h3 className="text-body text-gm-heading leading-body max-sm:text-body-sm flex items-center gap-2 font-bold">
              <SignTile Icon={Icon} tone={tone} />
              {/* Phones: the icon and the units say it (owner, 23 Dec 2026). */}
              <span className={group.notice ? undefined : "max-sm:sr-only"}>
                {group.name}
              </span>
            </h3>
            {group.notice ? (
              <p className="text-body-sm text-gm-text-secondary leading-body-sm">
                {group.notice}
              </p>
            ) : (
              <dl className="grid grid-cols-2 gap-x-2 sm:gap-3 lg:grid-cols-1">
                {group.stats.map((stat) => (
                  <div className="flex flex-col gap-0.5" key={stat.label}>
                    <dt className="text-gm-text-secondary text-caption leading-caption sm:ui-kicker max-sm:order-1">
                      {stat.label}
                    </dt>
                    {/* A figure not reported yet is words only, no dash
                            (owner, 13 Nov 2026). */}
                    {stat.value !== null && (
                      <dd className="font-gm-display text-gm-heading text-heading-sm leading-heading-sm sm:text-heading-md sm:leading-heading-md font-bold tabular-nums">
                        <StatFigure stat={stat} />
                      </dd>
                    )}
                    <dd
                      // Phones keep the figure alone, but never hide that days are
                      // missing behind it.
                      className={`text-caption text-gm-text-secondary leading-caption lg:text-body-sm lg:leading-body-sm ${
                        stat.value !== null && !stat.partial
                          ? "max-sm:sr-only"
                          : ""
                      }`}
                    >
                      {stat.value === null ? "Not reported yet" : stat.detail}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        );
      })}
    </ul>
  ) : (
    <p
      className={cn(HOME_CARD, "text-body-sm text-gm-text-secondary p-4")}
      role="status"
    >
      Figures for {shown.label.replace(" at MBIA", "")} are not available right
      now.
    </p>
  );
}

/** The month so far on the home page. */
export async function GrenadaInData() {
  if (await isSectionHidden("grenada-in-data")) return null;
  const { settings } = await fetchHomeContent();
  const words = sectionWords(settings, "grenada-in-data", {
    kicker: dataMonth().label,
    title: "Grenada in data",
  });
  return (
    <HomeSection
      tone="surface"
      {...words}
      link={{ href: "/climate", label: "Climate" }}
    >
      <MonthFigures />
    </HomeSection>
  );
}
