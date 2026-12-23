import { isProductKind, productTitle } from "@barrelsgd/gms/products";
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  ChevronRightIcon,
  CloudSunIcon,
  FileTextIcon,
  TornadoIcon,
  TriangleAlertIcon,
  WavesIcon,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { ClickToLoadMedia } from "@/components/home/click-to-load-media";
import {
  isWeekQuiet,
  SECTOR_CARD_WORDS,
  SectorDeskCard,
} from "@/components/home/data-sections";
import {
  DESK_CARD_ITEM,
  HOME_CARD,
  HomeSection,
} from "@/components/home/home-section";
import { fetchActiveAlerts } from "@/lib/cap";
import { alertsLevel } from "@/lib/cap-alerts";
import { postedLabel } from "@/lib/clock";
import type { PublishedContent } from "@/lib/cms";
import {
  contentHref,
  fetchHomeContent,
  isOptimizableImage,
  isSectionHidden,
  questionHref,
  sectionWords,
} from "@/lib/cms";
import type { DeskFeed, OfficialCard } from "@/lib/desk-feed";
import { buildDeskFeed } from "@/lib/desk-feed";
import { contentToArticle } from "@/lib/editorial";
import { mediaEmbed } from "@/lib/media-embed";
import { photoCredit } from "@/lib/photo-credit";
import { fetchPublishedProducts } from "@/lib/products";
import { redWarningIssuedAt } from "@/lib/red-warning";
import { STOCK_PICTURES } from "@/lib/stock-pictures";
import { cn } from "@/lib/utils";

/** The same bordered notice as "Grenada in data": one line, aligned to the heading. */
const NOTICE = cn(HOME_CARD, "text-body-sm text-gm-text-secondary p-4");

/** Unavailable, empty or content — the three states every CMS feed has. */
function FeedState({
  children,
  count,
  empty,
  unavailable,
}: {
  children: React.ReactNode;
  count: number;
  empty: string;
  /** Set when the feed could not be reached; never shown as "none". */
  unavailable: string | false;
}) {
  if (unavailable) {
    return (
      <p className={NOTICE} role="status">
        {unavailable}
      </p>
    );
  }
  if (count === 0) {
    return <p className={NOTICE}>{empty}</p>;
  }
  return children;
}

const NAME_SEPARATORS = /[\s._-]+/u;

/** "Example Admin" gives "EA"; one word gives its first two letters; no name gives "GMS". */
export function avatarInitials(name: string | null | undefined): string {
  const words = (name ?? "").split(NAME_SEPARATORS).filter(Boolean);
  if (words.length === 0) return "GMS";
  const letters =
    words.length > 1
      ? `${words[0]?.[0] ?? ""}${words.at(-1)?.[0] ?? ""}`
      : (words[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
}

/**
 * One desk post as a card: who posted it and when, the words, its picture (a
 * chart or map) and a link to the article, which carries any linked product.
 */
const FORMAT_LABEL = {
  audio: "Listen",
  video: "Watch",
  chart: "Chart",
} as const;

const PARAGRAPHS = /\s*\n\s*/gu;

function DeskPostCard({
  className,
  item,
}: {
  /** Extra classes on the item, such as hiding it where the row shows fewer cards. */
  className?: string;
  item: PublishedContent;
}) {
  const posted = item.publishedAt ?? item.updatedAt;
  const format = item.format ?? "standard";
  const media =
    format === "audio" || format === "video"
      ? mediaEmbed(format, item.mediaUrl ?? null)
      : null;
  // `relative` keeps the link's screen-reader text inside the scrolling row;
  // without it that hidden text widens the whole page on phones.
  return (
    <li className={cn(DESK_CARD_ITEM, className)}>
      <article className={cn(HOME_CARD, "flex h-full flex-col gap-2 sm:gap-3")}>
        {item.imageUrl && (
          <figure className="flex flex-col gap-1">
            <span className="bg-gm-surface-panel relative aspect-[2/1] overflow-hidden rounded-lg sm:aspect-[16/9]">
              <Image
                alt={item.imageAlt ?? ""}
                className="object-cover"
                fill
                sizes="(min-width: 640px) 24rem, 85vw"
                src={item.imageUrl}
                unoptimized={!isOptimizableImage(item.imageUrl)}
              />
            </span>
            {/* Every picture carries its credit; a missing one reads "Photo: GMS". */}
            <figcaption className="text-caption text-gm-text-muted leading-caption truncate">
              {photoCredit(item.imageCredit)}
            </figcaption>
          </figure>
        )}
        <header className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="bg-gm-sky-ink text-body-sm text-gm-text-inverse leading-body-sm dark:text-gm-navy flex size-10 shrink-0 items-center justify-center rounded-full font-bold"
          >
            {avatarInitials(item.authorName)}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-body text-gm-heading leading-body font-bold">
              {item.authorName ??
                item.authorRole ??
                "Grenada Meteorological Service"}
            </span>
            <span className="text-body-sm text-gm-text-secondary leading-body-sm">
              {item.authorName && item.authorRole && <>{item.authorRole} · </>}
              <time dateTime={posted}>{postedLabel(posted)}</time>
            </span>
          </span>
        </header>
        <h3 className="text-gm-heading text-heading-sm leading-heading-sm font-bold text-balance">
          <Link className="hover:underline" href={contentHref(item) as Route}>
            {item.title}
          </Link>
        </h3>
        {item.summary && (
          <p className="text-body-base leading-body-base">{item.summary}</p>
        )}
        {item.body.trim() !== "" && item.body !== item.summary && (
          // The post's own first lines, so a card reads as a post, not a headline.
          <p className="text-body-sm leading-body-sm text-gm-text-secondary line-clamp-4">
            {item.body.trim().replaceAll(PARAGRAPHS, " ")}
          </p>
        )}
        {item.basedOn && (
          // The issued product the post is about, linked to its live page.
          <p className="text-body-sm text-gm-text-secondary leading-body-sm">
            Based on{" "}
            <Link
              className="text-gm-blue-ink font-semibold underline"
              href={
                `/weather/issued/${encodeURIComponent(item.basedOn.productId)}` as Route
              }
            >
              the {item.basedOn.title ?? "issued product"}
            </Link>
          </p>
        )}
        {format !== "standard" && (
          <span className="bg-gm-surface-panel text-gm-heading text-label leading-label w-fit rounded-full px-2.5 py-0.5 font-bold tracking-wider uppercase">
            {FORMAT_LABEL[format]}
          </span>
        )}
        {item.linkedProduct && (
          <span className="bg-gm-surface-panel text-gm-heading text-label leading-label w-fit rounded-full px-2.5 py-0.5 font-bold tracking-wider uppercase">
            {item.linkedProduct.kind && isProductKind(item.linkedProduct.kind)
              ? productTitle(item.linkedProduct.kind)
              : item.linkedProduct.title}
          </span>
        )}
        {media && (
          <>
            {/* Nothing loads from the provider until the reader presses play. */}
            <ClickToLoadMedia
              embed={media}
              kind={format === "audio" ? "audio" : "video"}
              title={item.title}
            />
            <a
              className="text-body-sm text-gm-heading leading-body-sm w-fit font-semibold hover:underline"
              href={media.href}
              rel="noopener noreferrer"
              target="_blank"
            >
              {format === "audio" ? "Listen" : "Watch"} on {media.provider}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </>
        )}
        <Link
          className="gm-tap text-body text-gm-blue-ink leading-body mt-auto flex w-fit items-center gap-1 font-semibold hover:underline"
          href={contentHref(item) as Route}
        >
          Read the article
          <span className="sr-only">: {item.title}</span>
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </Link>
      </article>
    </li>
  );
}

const ALL_PRODUCTS = "/weather/issued";

const OFFICIAL_ICONS = {
  briefing: CloudSunIcon,
  bulletin: TriangleAlertIcon,
  outlook: TornadoIcon,
  marine: WavesIcon,
  climate: CalendarDaysIcon,
} satisfies Record<OfficialCard["kind"], unknown>;

const SHELF_PLACES = 4;

/** One place on the products shelf: a sign, a name and one quiet line. */
function ShelfTile({
  href,
  Icon,
  note,
  title,
}: {
  href: string;
  Icon: typeof WavesIcon;
  note: string;
  title: string;
}) {
  return (
    <li className="flex">
      <Link
        className="gm-press rounded-gm-card border-gm-border bg-background hover:border-gm-blue-ink flex w-full items-center gap-2.5 border px-3 py-2"
        href={href as Route}
      >
        <Icon aria-hidden="true" className="text-gm-sky-ink size-5 shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="text-body-sm text-gm-heading leading-body-sm font-bold">
            {title}
          </span>
          <span className="text-caption text-gm-text-secondary leading-caption tabular-nums">
            {note}
          </span>
        </span>
      </Link>
    </li>
  );
}

/**
 * The official products as a shelf under the posts: four at most, special
 * bulletins first, and the way to all the others. The posts are the desk's own
 * words, so the row above reads as a blog; the figures stand once, in the tabs
 * at the top (owner, 23 Dec 2026). A free place holds the link to every product.
 */
function OfficialShelf({ feed }: { feed: DeskFeed }) {
  if (!(feed.missingBriefing || feed.official.length > 0)) return null;
  return (
    <div className="mt-4 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-gm-heading text-body-base leading-body-base font-bold">
          Official products
        </h3>
        <Link
          className="gm-tap text-body-sm text-gm-blue-ink leading-body-sm flex min-h-11 items-center gap-1 font-semibold hover:underline"
          href={ALL_PRODUCTS as Route}
        >
          All products
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </Link>
      </div>
      {feed.missingBriefing && <p className={NOTICE}>{feed.missingBriefing}</p>}
      <ul
        aria-label="Official products"
        className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-3"
      >
        {feed.official.map((card) => (
          <ShelfTile
            href={card.href}
            Icon={OFFICIAL_ICONS[card.kind]}
            key={card.id}
            note={card.staleNote ?? card.issued}
            title={card.title}
          />
        ))}
        {feed.official.length < SHELF_PLACES && (
          <ShelfTile
            href={ALL_PRODUCTS}
            Icon={FileTextIcon}
            note="With a PDF of each"
            title="More forecasts and bulletins"
          />
        )}
      </ul>
    </div>
  );
}

/** Cards across on a desktop; phones and tablets swipe through them all. */
const ACROSS = 4;

/**
 * Hides a desk post where the desktop row has no place left for it. The official
 * cards and the warnings card come first and always show (`pinned`).
 */
export function deskPostVisibility(index: number, pinned: number): string {
  return pinned + index >= ACROSS ? "lg:hidden" : "";
}

// Phones and tablets: one row that swipes sideways (no scrollbar shown); a
// portrait tablet shows two cards and the edge of the third (owner, 23 Dec 2026:
// tablets use the phone's touch and spacing). Desktops and landscape tablets (lg
// and up): four in a grid (owner, 9 Nov 2026, after the Yr "Latest from the
// meteorologists" look). "All desk posts" leads to the rest.
const ROW =
  "gm-swipe -mx-4 flex snap-x snap-mandatory overscroll-x-contain sm:snap-proximity scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:-mx-6 sm:gap-4 sm:scroll-px-6 sm:px-6 [&::-webkit-scrollbar]:hidden lg:mx-0 lg:grid lg:grid-cols-4 lg:items-start lg:gap-5 lg:overflow-visible lg:px-0 lg:pb-0";

/**
 * From the Desk: the forecasters' blog, one row of cards that scrolls sideways.
 * CMS posts and report write-ups, pinned first, then newest; the issued forecasts
 * follow as small links (owner, 23 Dec 2026: the live figures are in the tabs
 * above, so the desk never repeats them). A week with a warning opens the row.
 * Under a red warning, posts older than the warning wait behind "Earlier posts";
 * newer posts stay in the row.
 */
export async function ForecastDesk() {
  if (await isSectionHidden("desk")) {
    // Hiding the desk never hides the week's warnings: the sector card stays.
    // The section heading names it, so the card drops its own header.
    const only = await SectorDeskCard({ header: false });
    if (!only) return null;
    return (
      <HomeSection
        kicker={SECTOR_CARD_WORDS.subtitle}
        title={SECTOR_CARD_WORDS.title}
      >
        <ul aria-label={SECTOR_CARD_WORDS.title} className={ROW}>
          {only}
        </ul>
      </HomeSection>
    );
  }
  // The sector card is awaited here, not rendered as an async element, so tests
  // can render the row. It starts with the other reads, so a slow outlook
  // delays nothing else.
  const alertsRead = fetchActiveAlerts();
  // Only a red warning splits the posts, and only by its issue time (CAP `sent`).
  // The detail reads start as soon as the alert list is in, alongside the rest.
  const warningIssuedAtRead = alertsRead.then((alerts) =>
    alertsLevel(alerts) === "take-action" ? redWarningIssuedAt(alerts) : null
  );
  const [content, products, alerts, warningIssuedAt, sectorCard] =
    await Promise.all([
      fetchHomeContent(),
      fetchPublishedProducts(),
      alertsRead,
      warningIssuedAtRead,
      SectorDeskCard(),
    ]);
  const { deskUpdates: updates, reportNotes: notes, settings } = content;
  const words = sectionWords(settings, "desk", {
    kicker: "Latest from the forecasters",
    title: "From the Desk",
  });
  const showNotes = !settings.hiddenSections.includes("reports");
  const level = alertsLevel(alerts);
  const feed = buildDeskFeed({
    level,
    posts: [...updates.articles, ...(showNotes ? notes.articles : [])],
    products: products.products,
    productsAvailable: products.status === "ok",
    warningIssuedAt,
  });
  const deskUnavailable =
    updates.status === "unavailable" && feed.official.length === 0;
  // A week with a warning leads the row; a quiet one stands after the posts.
  const quietWeek = level === "none" && (await isWeekQuiet());
  const pinned = sectorCard ? 1 : 0;
  const postCards = feed.posts.map((item, index) => (
    <DeskPostCard
      className={deskPostVisibility(index, pinned)}
      item={item}
      key={item.id}
    />
  ));
  const earlierCards = feed.earlierPosts.map((item) => (
    <DeskPostCard item={item} key={item.id} />
  ));
  return (
    <HomeSection
      {...words}
      link={{ href: "/explore/updates", label: "All desk posts" }}
    >
      {products.status === "unavailable" && (
        <p className={cn(NOTICE, "mb-3")} role="status">
          Issued forecasts cannot be retrieved right now. See{" "}
          <Link
            className="text-gm-blue-ink font-semibold underline"
            href="/weather/issued"
          >
            all issued products
          </Link>
          .
        </p>
      )}
      {deskUnavailable && sectorCard && (
        <p className={cn(NOTICE, "mb-3")} role="status">
          Desk updates cannot be retrieved right now.
        </p>
      )}
      <FeedState
        count={
          feed.official.length +
          feed.posts.length +
          feed.earlierPosts.length +
          (feed.missingBriefing ? 1 : 0) +
          (sectorCard ? 1 : 0)
        }
        empty="No forecasts or desk posts are published yet."
        unavailable={
          deskUnavailable &&
          !sectorCard &&
          "Desk updates cannot be retrieved right now."
        }
      >
        <ul aria-label="Latest from the forecast desk" className={ROW}>
          {!quietWeek && sectorCard}
          {postCards}
          {quietWeek && sectorCard}
        </ul>
        <OfficialShelf feed={feed} />
        {earlierCards.length > 0 && (
          <details className="mt-3">
            <summary className="text-body text-gm-blue-ink leading-body cursor-pointer font-semibold">
              Earlier posts ({earlierCards.length})
            </summary>
            <ul aria-label="Earlier desk posts" className={cn(ROW, "mt-3")}>
              {earlierCards}
            </ul>
          </details>
        )}
      </FeedState>
    </HomeSection>
  );
}

/** Editorial stories: one lead, the rest in a side column. */
export async function Stories() {
  if (await isSectionHidden("stories")) return null;
  const { stories: result, settings } = await fetchHomeContent();
  const words = sectionWords(settings, "stories", {
    kicker: "Earth & Weather",
    title: "Weather news",
  });
  const [lead, ...rest] = result.articles.map(contentToArticle);
  return (
    <HomeSection
      {...words}
      link={{ href: "/explore/news", label: "More stories" }}
    >
      <FeedState
        count={lead ? 1 : 0}
        empty="No stories are published yet."
        unavailable={
          result.status === "unavailable" &&
          "Stories cannot be retrieved right now."
        }
      >
        {lead && (
          <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Link
              className="group flex flex-col gap-2"
              href={lead.href as Route}
            >
              <span className="rounded-gm-card bg-gm-surface-panel relative aspect-video overflow-hidden">
                <Image
                  alt=""
                  className="object-cover"
                  fill
                  sizes="(min-width: 1024px) 60vw, 100vw"
                  src={lead.imageUrl}
                  unoptimized={!isOptimizableImage(lead.imageUrl)}
                />
              </span>
              <span className="text-caption text-gm-text-muted leading-caption">
                {lead.imageCredit}
              </span>
              <span className="text-gm-heading text-heading-base leading-heading-base font-bold text-balance group-hover:underline">
                {lead.title}
              </span>
              <span className="text-body-base text-gm-text-secondary leading-body-base">
                {lead.summary}
              </span>
              <span className="text-body-sm text-gm-text-muted leading-body-sm">
                GMS · {lead.published}
              </span>
            </Link>
            <ul className="flex flex-col gap-3 sm:gap-4 md:grid md:grid-cols-2 md:content-start lg:flex">
              {/* Six rows; phones show three (owner, 1 Nov 2026). */}
              {rest.slice(0, 6).map((story, index) => (
                <li
                  className={cn(index >= 3 && "hidden sm:block")}
                  key={story.id}
                >
                  <Link
                    className="group grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3"
                    href={story.href as Route}
                  >
                    <span className="flex flex-col gap-1">
                      <span className="bg-gm-surface-panel relative aspect-video overflow-hidden rounded-lg">
                        <Image
                          alt=""
                          className="object-cover"
                          fill
                          sizes="120px"
                          src={story.imageUrl}
                          unoptimized={!isOptimizableImage(story.imageUrl)}
                        />
                      </span>
                      {/* One line under a small picture; the full credit is
                          on hover and on the story page (owner, 10 Nov 2026). */}
                      <span
                        className="text-caption text-gm-text-muted leading-caption truncate"
                        title={story.imageCredit ?? undefined}
                      >
                        {story.imageCredit}
                      </span>
                    </span>
                    <span className="flex flex-col gap-1">
                      <span className="text-body-base text-gm-heading leading-body-base font-bold group-hover:underline">
                        {story.title}
                      </span>
                      <span className="text-body-sm text-gm-text-muted leading-body-sm">
                        {story.published}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </FeedState>
    </HomeSection>
  );
}

/** The questions people ask most, answered in the CMS by GMS. */
export async function Explained() {
  if (await isSectionHidden("questions")) return null;
  const { questions, settings } = await fetchHomeContent();
  const words = sectionWords(settings, "questions", {
    kicker: "Explained by GMS",
    title: "Questions about the weather",
  });
  return (
    <HomeSection
      {...words}
      link={{ href: "/explore/explained", label: "All questions" }}
    >
      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Link
          className="group rounded-gm-card bg-gm-navy text-gm-text-inverse grid grid-cols-[7.5rem_minmax(0,1fr)] overflow-hidden md:flex md:flex-col"
          href="/explore/explained"
        >
          {/* A real weather photo instead of empty navy (owner, 10 Nov 2026).
              Phones: a compact row, so the questions start on the same screen
              (owner, 23 Dec 2026). */}
          <span className="relative block md:min-h-40 md:flex-1">
            {/* Decorative inside the link: its words name it, the credit is visible. */}
            <Image
              alt=""
              className="object-cover"
              fill
              sizes="(min-width: 768px) 50vw, 120px"
              src={STOCK_PICTURES.explained.src}
            />
          </span>
          <span className="flex flex-col gap-1 p-4 md:gap-2 md:px-6 md:pb-6">
            <span className="text-gm-accent text-label leading-label font-bold tracking-wider uppercase">
              Grenada weather
            </span>
            <span className="max-md:text-heading-sm max-md:leading-heading-sm md:font-gm-heading md:text-gm-display font-bold text-balance md:tracking-wide md:uppercase">
              Grenada's weather and climate, explained
            </span>
            <span className="text-body-base text-gm-text-inverse/85 leading-body-base hidden max-w-prose md:block">
              Plain-language explainers from the forecast desk: trade winds,
              tropical waves, rain shadows and what a forecast really says.
            </span>
            <span className="gm-tap text-body text-gm-accent leading-body flex items-center gap-1 font-semibold group-hover:underline">
              Read the explainers
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </span>
            <span className="text-caption text-gm-text-inverse/70 leading-caption">
              {STOCK_PICTURES.explained.credit}
            </span>
          </span>
        </Link>
        <div>
          <FeedState
            count={questions.questions.length}
            empty="No questions are published yet."
            unavailable={
              questions.status === "unavailable" &&
              "Questions cannot be retrieved right now."
            }
          >
            <ul className="border-gm-border border-t">
              {/* Five; phones show three (owner, 23 Dec 2026). */}
              {questions.questions.map((item, index) => (
                <li
                  className={cn(
                    "border-gm-border border-b",
                    index >= 3 && "max-md:hidden"
                  )}
                  key={item.id}
                >
                  <Link
                    className="text-body-base text-gm-heading leading-body-base active:text-gm-blue-ink flex min-h-11 items-center justify-between gap-3 py-2.5 font-semibold hover:underline sm:py-3.5"
                    href={questionHref(item.slug) as Route}
                  >
                    {item.question}
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-4 shrink-0"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </FeedState>
          <Link
            className="gm-press rounded-gm-card bg-gm-surface-panel text-body-base text-gm-heading leading-body-base mt-3 flex items-center justify-between gap-3 px-4 py-3 font-semibold hover:underline sm:mt-4 sm:p-4"
            href="/explore/ask"
          >
            Have a question? Ask a meteorologist
            <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0" />
          </Link>
        </div>
      </div>
    </HomeSection>
  );
}
