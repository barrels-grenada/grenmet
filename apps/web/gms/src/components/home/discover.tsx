import type { LucideIcon } from "lucide-react";
import {
  BookOpenIcon,
  CloudRainIcon,
  LightbulbIcon,
  MoonIcon,
  TornadoIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { HomeSection } from "@/components/home/home-section";
import { clock12 } from "@/lib/clock";
import type { DiscoverContent } from "@/lib/cms";
import {
  contentHref,
  fetchHomeContent,
  isSectionHidden,
  quizHref,
  sectionWords,
} from "@/lib/cms";
import { weatherWords } from "@/lib/glossary";
import { sunTimes } from "@/lib/sky";
import { cn } from "@/lib/utils";

/** Shown in place of the moon phase until the almanac data exists (owner, 5 Nov 2026). */
export const MOON_COMING_SOON = "Moon and tides coming soon";

const TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  hour: "2-digit",
  minute: "2-digit",
});
const GRENADA_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Grenada",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

interface Card {
  /** The quiet last line: what a press opens. A fact names its source there instead. */
  action?: string;
  detail: string;
  href: string | null;
  Icon: LucideIcon;
  key: string;
  kicker: string;
  /** The card is pale, so its words are navy. */
  light?: boolean;
  /** A second short entry in the same card. */
  more?: { detail: string; title: string };
  /** Where a fact comes from, shown once under the text (owner, 10 Nov 2026). */
  source?: string;
  title: string;
  tone: string;
}

/**
 * Tonight's sun, calculated; an editor's sky note leads if set. The moon's phase
 * is not shown until the almanac database holds its figures (owner, 5 Nov
 * 2026), so the tile says "Moon and tides coming soon" and keeps the sun times.
 */
export function skyCard(now: Date, note: DiscoverContent["skyNote"]): Card {
  const today = GRENADA_DAY.format(now);
  const { sunrise, sunset } = sunTimes(today);
  return {
    key: "sky",
    kicker: "Tonight",
    title: note?.title ?? MOON_COMING_SOON,
    detail:
      note?.note ??
      `Sunrise ${clock12(TIME.format(sunrise))} · sunset ${clock12(TIME.format(sunset))}`,
    href: "/weather/sun-and-sky",
    action: "Sun and sky",
    Icon: MoonIcon,
    tone: "from-gm-navy to-gm-sky-mid text-gm-text-inverse",
  };
}

/**
 * Two words from the site's own glossary, new ones each day. It fills the fourth
 * place when the CMS has nothing for one of the cards: "On this day" has an
 * entry only in the weeks round one (owner, 23 Dec 2026: two cards per row).
 */
export function wordCard(now: Date): Card {
  const [first, second] = weatherWords(GRENADA_DAY.format(now));
  return {
    key: "word",
    kicker: "Weather words",
    title: first.term,
    detail: first.meaning,
    more: { title: second.term, detail: second.meaning },
    href: "/explore/glossary",
    action: "All weather words",
    Icon: BookOpenIcon,
    tone: "from-gm-sky-deep via-gm-sky-deep to-gm-sky-mid text-gm-text-inverse",
  };
}

const CARDS = 4;

function cmsCards(
  discover: DiscoverContent | null
): Record<string, Card | null> {
  const entry = discover?.onThisDay;
  const quiz = discover?.quiz;
  const fact = discover?.fact;
  return {
    "on-this-day": entry
      ? {
          key: "on-this-day",
          kicker: `On this day · ${entry.day} ${MONTHS[entry.month - 1]} ${entry.year}`,
          title: entry.title,
          detail: entry.whatHappened,
          href: entry.story
            ? contentHref({ collection: "stories", slug: entry.story.slug })
            : "/explore/history/hurricanes",
          action: entry.story ? "Read the story" : "Hurricane history",
          Icon: TornadoIcon,
          tone: "from-gm-sky-deep to-gm-sky-mid text-gm-text-inverse",
        }
      : null,
    quiz: quiz
      ? {
          key: "quiz",
          kicker: "Weather quiz",
          title: quiz.title,
          detail: quiz.intro ?? `${quiz.questionCount} questions`,
          action: `Start · ${quiz.questionCount} questions`,
          href: quizHref(quiz.slug),
          Icon: CloudRainIcon,
          light: true,
          tone: "from-gm-cloud to-gm-sky text-gm-navy",
        }
      : null,
    fact: fact
      ? {
          key: "fact",
          kicker: "Did you know",
          title: fact.title,
          detail: fact.fact,
          source: fact.source,
          href: fact.sourceUrl,
          Icon: LightbulbIcon,
          tone: "from-gm-sky-mid to-gm-sky-deep text-gm-text-inverse",
        }
      : null,
  };
}

const CARD =
  "relative isolate flex h-full w-full flex-col gap-1 overflow-hidden rounded-gm-card shadow-card ring-gm-text-inverse/10 ring-1 ring-inset bg-linear-to-br p-3 md:p-4 ui-press";

const LINE = "border-t border-current/20 pt-2";

/**
 * Three voices on a changing sky: the label is a chip with the card's sign, the
 * heading has its own colour, the text is plain. Thin lines part one entry from
 * the next (owner, 23 Dec 2026: headings must not look like the text).
 */
function CardBody({ card }: { card: Card }) {
  const { Icon } = card;
  const last = card.source ? `Source: ${card.source}` : card.action;
  // Plain strings: `cn` would take the text sizes for colours and drop them.
  const heading = `text-body-base leading-body-base font-bold text-balance ${card.light ? "text-gm-navy" : "text-gm-accent"}`;
  return (
    <>
      <Icon
        aria-hidden="true"
        className={cn(
          "absolute -right-5 -bottom-5 -z-10 size-24 -rotate-6 md:size-28",
          card.light ? "opacity-15" : "text-gm-icon-sun opacity-25"
        )}
        strokeWidth={1.25}
      />
      <span
        className={`${card.light ? "bg-gm-navy text-gm-text-inverse" : "bg-gm-text-inverse/15"} text-label leading-label mb-1 flex w-fit items-center gap-1.5 rounded-full px-2 py-1 font-bold tracking-wide whitespace-nowrap uppercase`}
      >
        <Icon
          aria-hidden="true"
          className="text-gm-icon-sun size-3.5 shrink-0"
        />
        {card.kicker}
      </span>
      <span className={heading}>{card.title}</span>
      {/* Eight lines hold the 200 characters a fact can have. */}
      <span className="text-body-sm leading-body-sm line-clamp-8">
        {card.detail}
      </span>
      {card.more && (
        <span className={cn(LINE, "mt-1.5 flex flex-col gap-1")}>
          <span className={heading}>{card.more.title}</span>
          <span className="text-body-sm leading-body-sm line-clamp-5">
            {card.more.detail}
          </span>
        </span>
      )}
      {last && (
        <span className="mt-auto pt-2">
          <span
            className={`${LINE} text-caption leading-caption block font-semibold`}
          >
            {last}
            {!card.source && <span aria-hidden="true"> →</span>}
          </span>
        </span>
      )}
    </>
  );
}

/** Site pages use Link, sources open as plain links, and no link is a card. */
function CardLink({ card }: { card: Card }) {
  if (!card.href)
    return (
      <div className={cn(CARD, card.tone)}>
        <CardBody card={card} />
      </div>
    );
  if (card.href.startsWith("/"))
    return (
      <Link className={cn(CARD, card.tone)} href={card.href as Route}>
        <CardBody card={card} />
      </Link>
    );
  return (
    <a className={cn(CARD, card.tone)} href={card.href}>
      <CardBody card={card} />
    </a>
  );
}

/**
 * Discover (fun, facts and history): at most four cards, in the order editors
 * choose. Tonight's sky is calculated; the rest appear only when published.
 */
export async function Discover({ now = new Date() }: { now?: Date } = {}) {
  if (await isSectionHidden("discover")) return null;
  const { discover, settings } = await fetchHomeContent();
  const fromCms = cmsCards(discover);
  const cards = settings.discoverCards
    .map((key) =>
      key === "sky" ? skyCard(now, discover?.skyNote ?? null) : fromCms[key]
    )
    .filter((card): card is Card => Boolean(card))
    .slice(0, CARDS);
  if (cards.length === 0) return null;
  // An odd number leaves a hole in the phone's two columns.
  if (cards.length % 2 === 1) cards.push(wordCard(now));
  const words = sectionWords(settings, "discover", {
    kicker: "Fun, facts and history",
    title: "Discover",
  });
  return (
    <HomeSection tone="surface" {...words}>
      {/* Phones: two per row (owner, 23 Dec 2026). Wider: one row. */}
      <ul className="grid grid-cols-2 gap-3 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
        {cards.map((card) => (
          <li className="flex" key={card.key}>
            <CardLink card={card} />
          </li>
        ))}
      </ul>
    </HomeSection>
  );
}
