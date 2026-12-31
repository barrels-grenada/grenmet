import type { PublicPublishedProduct } from "@barrelsgd/api-client";
import type { ProductKind } from "@barrelsgd/gms/products";
import {
  ISSUE_TIMES,
  isCurrentProduct,
  isProductKind,
  LAND_FORECAST_KINDS,
  productTitle,
  withForecastSchedule,
} from "@barrelsgd/gms/products";

import { postedLabel } from "@/lib/clock";
import type { PublishedContent } from "@/lib/cms";
import type { WarningLevel } from "@/lib/warning-level";

/**
 * An issued GMS product as a small link under the desk posts. Its figures stand
 * in the forecast tabs at the top of the page, so nothing is said twice (owner,
 * 23 Dec 2026).
 */
export interface OfficialCard {
  href: string;
  id: string;
  /** When it was issued: "Today at 12:00 p.m." */
  issued: string;
  kind: "briefing" | "bulletin" | "climate" | "marine" | "outlook";
  /**
   * Set only when the product is no longer current (the API normally omits
   * those). An expired briefing reads "Expired <time> · next forecast due <time>".
   */
  staleNote: string | null;
  title: string;
}

export interface DeskFeed {
  /**
   * Desk posts behind "Earlier posts": under a red (take action) warning, the
   * ones older than the warning's issue time (owner, 5 Nov 2026).
   */
  earlierPosts: PublishedContent[];
  /**
   * When the products feed answered but no public forecast is in effect (the
   * API leaves out expired ones): "The next forecast is due at 12:00 p.m."
   */
  missingBriefing: string | null;
  official: OfficialCard[];
  /** Desk posts shown in the row, newest first (pinned posts lead). */
  posts: PublishedContent[];
}

const MAX_POSTS = 5;
/** Products on the shelf; the rest stand on the issued products page. */
const MAX_OFFICIAL = 4;
/** Only the newest three pinned posts lead; any further pins sort by date. */
const MAX_PINNED_POSTS = 3;
const FORECAST_KINDS: readonly ProductKind[] = LAND_FORECAST_KINDS;
/** Products with a fixed time of issue. Everything else is a special bulletin. */
const REGULAR_KINDS: readonly string[] = [
  ...FORECAST_KINDS,
  "marine-forecast",
  "outlook",
  "climate-bulletin",
];

/** A product's local "YYYY-MM-DDTHH:mm" (Grenada) as a posted-style label. */
function localLabel(value: string | undefined, now: Date): string | null {
  if (!value) return null;
  const time = Date.parse(`${value}:00-04:00`);
  return Number.isFinite(time)
    ? postedLabel(new Date(time).toISOString(), now)
    : null;
}

const clock = (time: string) => {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const suffix = hours < 12 ? "a.m." : "p.m.";
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${String(minutes).padStart(2, "0")} ${suffix}`;
};

/**
 * When the next public forecast is due, in Grenada time: "12:00 p.m.",
 * "7:00 a.m. tomorrow", or within the hour after an issue time "now (the
 * 7:00 a.m. forecast)", because that one is being prepared.
 */
export function nextForecastDue(
  now: Date,
  kinds: readonly ProductKind[] = FORECAST_KINDS
): string {
  const times = kinds.flatMap((kind) => ISSUE_TIMES[kind] ?? []).sort();
  const local = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  const minutesNow = local.getUTCHours() * 60 + local.getUTCMinutes();
  const minutesOf = (time: string) => {
    const [h = 0, m = 0] = time.split(":").map(Number);
    return h * 60 + m;
  };
  const due = times.find(
    (time) => minutesNow >= minutesOf(time) && minutesNow < minutesOf(time) + 60
  );
  if (due) return `now (the ${clock(due)} forecast)`;
  const next = times.find((time) => minutesOf(time) > minutesNow);
  return next ? clock(next) : `${clock(times[0] ?? "07:00")} tomorrow`;
}

/** The placeholder briefing's words; "p.m." already ends the sentence. */
function noForecastNote(now: Date): string {
  const due = nextForecastDue(now);
  return `No public forecast is in effect right now. The next forecast is due ${due}${due.endsWith(".") ? "" : "."}`;
}

/**
 * An expired forecast's note: when it expired and when the next one is due. The
 * Marine Forecast passes its own kind, because its next issue is 05:00, not
 * the land forecast times.
 */
function expiredBriefingNote(
  expiredAt: string | null,
  now: Date,
  kinds?: readonly ProductKind[]
): string {
  const expired = expiredAt ? `Expired ${expiredAt}` : "Expired";
  return `${expired} · next forecast due ${nextForecastDue(now, kinds)}`;
}

/** A product's issue time (Grenada local), falling back to its publish time. */
function issuedTime(product: PublicPublishedProduct): number {
  const issued = product.values.issuedAt;
  const time = issued ? Date.parse(`${issued}:00-04:00`) : Number.NaN;
  return Number.isFinite(time) ? time : Date.parse(product.publishedAt);
}

function newest(products: PublicPublishedProduct[], kinds: readonly string[]) {
  return products
    .filter((product) => kinds.includes(product.kind))
    .sort((a, b) => issuedTime(b) - issuedTime(a))[0];
}

function isInForce(product: PublicPublishedProduct, now: Date): boolean {
  if (!isProductKind(product.kind)) return false;
  return isCurrentProduct(
    {
      id: product.id,
      kind: product.kind,
      values: product.values,
      publishedAt: product.publishedAt,
      revision: product.revision,
    },
    now.getTime()
  );
}

/** The newest public (land) forecast, the one the desk pins first. */
function newestForecast(products: PublicPublishedProduct[]) {
  return newest(products, FORECAST_KINDS);
}

/**
 * Whether a public forecast is in force, judged as the desk's briefing card
 * is. An unreadable feed passes no products, so it reads as false.
 */
export function hasForecastInForce(
  products: PublicPublishedProduct[],
  now = new Date()
): boolean {
  const forecast = newestForecast(products);
  return forecast ? isInForce(forecast, now) : false;
}

/** A desk post's time (publish, else last update), for ordering and the red-warning split. */
function postTime(post: PublishedContent): number {
  return Date.parse(post.publishedAt ?? post.updatedAt);
}

function officialCard(
  product: PublicPublishedProduct,
  kind: OfficialCard["kind"],
  now: Date
): OfficialCard | null {
  if (!isProductKind(product.kind)) return null;
  const values = withForecastSchedule(product.kind, product.values);
  const validTo = localLabel(values.validTo, now);
  let staleNote: string | null = null;
  if (!isInForce(product, now)) {
    if (kind === "briefing") {
      staleNote = expiredBriefingNote(validTo, now);
    } else if (kind === "marine") {
      staleNote = expiredBriefingNote(validTo, now, ["marine-forecast"]);
    } else {
      staleNote = "No longer in effect";
    }
  }
  return {
    staleNote,
    href: `/weather/issued/${product.id}`,
    id: product.id,
    issued:
      localLabel(values.issuedAt, now) ?? postedLabel(product.publishedAt, now),
    kind,
    title: productTitle(product.kind),
  };
}

/**
 * The From the Desk feed (homepage v2, owner 1 Nov 2026): the latest public
 * forecast (by issue time) pinned first, then the latest Marine Forecast,
 * Tropical Weather Outlook and Climate Bulletin (owner, 5 Nov 2026), then up to
 * three pinned desk posts, then the other desk posts and report write-ups newest
 * first. Official cards always lead. Under a red ("take action") warning, desk
 * posts older than the warning's issue time wait behind "Earlier posts"; newer
 * ones stay in the row. With the issue time unknown, every desk post waits.
 */
export function buildDeskFeed({
  level,
  now = new Date(),
  posts,
  products,
  productsAvailable = true,
  warningIssuedAt = null,
}: {
  level: WarningLevel;
  now?: Date;
  posts: PublishedContent[];
  products: PublicPublishedProduct[];
  /** False when the products feed failed; then nothing is said about forecasts here. */
  productsAvailable?: boolean;
  /**
   * When the earliest take-action warning in effect was issued (epoch ms), or
   * null when it is unknown. Only read under a take-action level.
   */
  warningIssuedAt?: number | null;
}): DeskFeed {
  const briefing = newestForecast(products);
  const marine = newest(products, ["marine-forecast"]);
  const outlook = newest(products, ["outlook"]);
  const climate = newest(products, ["climate-bulletin"]);
  // A special bulletin or advisory in force comes before the daily products.
  const bulletins = products
    .filter(
      (product) =>
        !REGULAR_KINDS.includes(product.kind) && isInForce(product, now)
    )
    .sort((a, b) => issuedTime(b) - issuedTime(a))
    // The forecasts of the day keep a place, however many bulletins there are.
    .slice(0, MAX_OFFICIAL - 2);
  const official = [
    ...bulletins.map((product) => officialCard(product, "bulletin", now)),
    briefing && officialCard(briefing, "briefing", now),
    marine && officialCard(marine, "marine", now),
    outlook && officialCard(outlook, "outlook", now),
    climate && officialCard(climate, "climate", now),
  ]
    .filter((card): card is OfficialCard => Boolean(card))
    .slice(0, MAX_OFFICIAL);
  // Up to three pinned posts lead the desk posts (owner, 1 Nov 2026), newest
  // first; any further pinned posts sort with the rest by date.
  const newestFirst = [...posts].sort((a, b) => postTime(b) - postTime(a));
  const leading = newestFirst
    .filter((post) => post.pinned === true)
    .slice(0, MAX_PINNED_POSTS);
  const sorted = [
    ...leading,
    ...newestFirst.filter((post) => !leading.includes(post)),
  ].slice(0, MAX_POSTS);
  const behindWarning = (post: PublishedContent) =>
    level === "take-action" &&
    (warningIssuedAt === null || postTime(post) < warningIssuedAt);
  return {
    earlierPosts: sorted.filter(behindWarning),
    missingBriefing:
      productsAvailable && !briefing ? noForecastNote(now) : null,
    official,
    posts: sorted.filter((post) => !behindWarning(post)),
  };
}
