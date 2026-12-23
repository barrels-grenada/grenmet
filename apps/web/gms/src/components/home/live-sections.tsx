import { isProductKind, productTitle } from "@barrelsgd/gms/products";
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  ChevronRightIcon,
  CloudSunIcon,
  TornadoIcon,
  WavesIcon,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { CardPictureArea } from "@/components/home/card-picture";
import { ClickToLoadMedia } from "@/components/home/click-to-load-media";
import {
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
import type { OfficialCard } from "@/lib/desk-feed";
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
      <article className={cn(HOME_CARD, "flex h-full flex-col gap-3")}>
        <header className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="bg-gm-sky-ink text-body-sm text-gm-text-inverse leading-body-sm dark:text-gm-navy flex size-10 shrink-0 items-center justify-center rounded-full font-bold"
          >
            {avatarInitials(item.authorName)}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-body text-gm-heading leading-body font-bold">
              {item.authorName ?? "Grenada Meteorological Service"}
            </span>
            <span className="text-body-sm text-gm-text-secondary leading-body-sm">
              {item.authorRole && <>{item.authorRole} · </>}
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
        {item.imageUrl && (
          <figure className="flex flex-col gap-1">
            <span className="bg-gm-surface-panel relative aspect-[4/3] overflow-hidden rounded-lg">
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
            <figcaption className="text-caption text-gm-text-muted leading-caption">
              {photoCredit(item.imageCredit)}
            </figcaption>
          </figure>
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
          className="text-body text-gm-blue-ink leading-body mt-auto flex w-fit items-center gap-1 font-semibold hover:underline"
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

/**
 * An issued product as an official card: the same light border as every desk
 * card, so only the navy label marks it official (owner, 10 Nov 2026); the
 * product's own summary, a picture below the words (the pinned desk post based
 * on the product, else the card type's standard photo), issue and validity
 * times and a link to the
 * issued product. Official cards carry no emoji.
 */
const OFFICIAL_ICONS = {
  briefing: CloudSunIcon,
  outlook: TornadoIcon,
  marine: WavesIcon,
  climate: CalendarDaysIcon,
} satisfies Record<OfficialCard["kind"], unknown>;

function OfficialProductCard({ card }: { card: OfficialCard }) {
  const Icon = OFFICIAL_ICONS[card.kind];
  return (
    <li className={DESK_CARD_ITEM}>
      <article className={cn(HOME_CARD, "flex h-full flex-col gap-3")}>
        <header className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="bg-gm-navy text-body-sm text-gm-text-inverse leading-body-sm flex size-10 shrink-0 items-center justify-center rounded-full font-bold"
          >
            GMS
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-body text-gm-heading leading-body font-bold">
              GMS forecast office
            </span>
            <span className="text-body-sm text-gm-text-secondary leading-body-sm">
              Official product
            </span>
          </span>
        </header>
        <span className="bg-gm-navy text-gm-text-inverse text-label leading-label dark:bg-gm-surface-muted w-fit rounded-full px-2.5 py-0.5 font-bold tracking-wider uppercase">
          {card.kind === "briefing" ? "Official briefing" : "Official"}
        </span>
        <h3 className="text-gm-heading text-heading-sm leading-heading-sm font-bold text-balance">
          <Link className="hover:underline" href={card.href as Route}>
            {card.title}
          </Link>
        </h3>
        {card.summary && (
          <p className="text-body-base leading-body-base line-clamp-5">
            {card.summary}
          </p>
        )}
        <CardPictureArea icon={Icon} picture={card.picture} />
        <p className="bg-gm-surface text-body-sm text-gm-text-secondary leading-body-sm rounded-lg px-3 py-2 tabular-nums">
          {card.issued}
          {card.valid && <> · {card.valid}</>}
        </p>
        {card.staleNote && (
          <p className="text-body-sm text-gm-heading leading-body-sm font-semibold">
            {card.staleNote}
          </p>
        )}
        <Link
          className="text-body text-gm-blue-ink leading-body mt-auto flex w-fit items-center gap-1 font-semibold hover:underline"
          href={card.href as Route}
        >
          Read the {card.title}
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </Link>
      </article>
    </li>
  );
}

/** Cards across: two on portrait tablets (md), four from lg up. */
const ACROSS = { md: 2, lg: 4 } as const;

/**
 * Hides a desk post where the row has no place left for it. The official cards
 * and the warnings card come first and always show (`pinned`); posts fill what
 * remains of the two (md) or four (lg) places. Phones swipe through them all.
 */
export function deskPostVisibility(index: number, pinned: number): string {
  const position = pinned + index;
  if (position >= ACROSS.lg) return "md:hidden";
  if (position >= ACROSS.md) return "md:max-lg:hidden";
  return "";
}

// Phones and small tablets: one row that swipes sideways (no scrollbar shown).
// Portrait tablets (md) show two cards across (owner, 13 Nov 2026: three left too
// little room for a headline) and laptops and landscape tablets (lg and up) four,
// in a grid with no scrollbar (owner, 9 Nov 2026, after the Yr
// "Latest from the meteorologists" look). Official cards and the week's warnings
// card always show; desk posts fill the remaining places and "All desk posts"
// leads to the rest (deskPostVisibility). Cards keep their own height.
const ROW =
  "-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:-mx-6 sm:scroll-px-6 sm:px-6 [&::-webkit-scrollbar]:hidden md:mx-0 md:grid md:grid-cols-2 md:items-start md:overflow-visible md:px-0 md:pb-0 lg:grid-cols-4 lg:gap-5";

/**
 * From the Desk (homepage v2, owner 1 Nov 2026): one row of cards that
 * scrolls sideways. The latest public forecast is pinned first and the latest
 * Tropical Weather Outlook follows, both read live from FastAPI; then the
 * desk posts and report write-ups from the CMS, newest first. Under a red
 * warning, desk posts older than the warning wait behind "Earlier posts" so the
 * official words lead; newer posts stay in the row.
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
    cardPictures: content.cardPictures,
    level,
    posts: [...updates.articles, ...(showNotes ? notes.articles : [])],
    products: products.products,
    productsAvailable: products.status === "ok",
    warningIssuedAt,
  });
  const deskUnavailable =
    updates.status === "unavailable" && feed.official.length === 0;
  // Official cards and the warnings card always show; posts fill the places left.
  const pinned =
    feed.official.length +
    (feed.missingBriefing ? 1 : 0) +
    (sectorCard ? 1 : 0);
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
          {feed.missingBriefing && (
            <li className={DESK_CARD_ITEM}>
              <article className={cn(HOME_CARD, "flex h-full flex-col gap-3")}>
                <span className="bg-gm-navy text-gm-text-inverse text-label leading-label dark:bg-gm-surface-muted w-fit rounded-full px-2.5 py-0.5 font-bold tracking-wider uppercase">
                  Official briefing
                </span>
                <h3 className="text-gm-heading text-heading-sm leading-heading-sm font-bold">
                  Public Weather Forecast
                </h3>
                <p className="text-body-base leading-body-base">
                  {feed.missingBriefing}
                </p>
                <Link
                  className="text-body text-gm-blue-ink leading-body mt-auto flex w-fit items-center gap-1 font-semibold hover:underline"
                  href={"/weather/issued" as Route}
                >
                  All issued products
                  <ArrowRightIcon aria-hidden="true" className="size-4" />
                </Link>
              </article>
            </li>
          )}
          {feed.official.map((card) => (
            <OfficialProductCard card={card} key={card.id} />
          ))}
          {sectorCard}
          {postCards}
        </ul>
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
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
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
            <ul className="flex flex-col gap-4">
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
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Link
          className="group rounded-gm-card bg-gm-navy text-gm-text-inverse flex flex-col gap-2 overflow-hidden pb-6"
          href="/explore/explained"
        >
          {/* A real weather photo fills the top instead of empty navy (owner, 10 Nov 2026). */}
          <span className="relative block min-h-40 flex-1">
            {/* Decorative inside the link: its words name it, the credit is visible. */}
            <Image
              alt=""
              className="object-cover"
              fill
              sizes="(min-width: 1024px) 40vw, 100vw"
              src={STOCK_PICTURES.explained.src}
            />
          </span>
          <span className="text-gm-accent text-label leading-label mt-2 px-6 font-bold tracking-wider uppercase">
            Grenada weather
          </span>
          <span className="font-gm-heading text-gm-display px-6 font-bold tracking-wide text-balance uppercase">
            Grenada's weather and climate, explained
          </span>
          <span className="text-body-base text-gm-text-inverse/85 leading-body-base max-w-prose px-6">
            Plain-language explainers from the forecast desk: trade winds,
            tropical waves, rain shadows and what a forecast really says.
          </span>
          <span className="text-body text-gm-accent leading-body flex items-center gap-1 px-6 font-semibold group-hover:underline">
            Read the explainers
            <ArrowRightIcon aria-hidden="true" className="size-4" />
          </span>
          <span className="text-caption text-gm-text-inverse/70 leading-caption px-6">
            {STOCK_PICTURES.explained.credit}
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
              {questions.questions.map((item) => (
                <li className="border-gm-border border-b" key={item.id}>
                  <Link
                    className="text-body-base text-gm-heading leading-body-base flex items-center justify-between gap-3 py-3.5 font-semibold hover:underline"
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
            className="rounded-gm-card bg-gm-surface-panel text-body-base text-gm-heading leading-body-base mt-4 flex items-center justify-between gap-3 p-4 font-semibold hover:underline"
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
