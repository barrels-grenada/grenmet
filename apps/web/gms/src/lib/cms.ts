import "server-only";
import type { CardPictureKind } from "@barrelsgd/gms/card-pictures";
import { CARD_PICTURE_KINDS } from "@barrelsgd/gms/card-pictures";
import type { HomeSectionKey } from "@barrelsgd/gms/home-sections";
import { cache } from "react";
import { z } from "zod";
import { isCmsMediaUrl } from "@/lib/cms-images";
import { env } from "@/lib/env";
import { reportReadError } from "@/lib/report-read-error";

/** Editorial only; reports and datasets are FastAPI products. */
export const CONTENT_COLLECTIONS = [
  "desk-updates",
  "stories",
  "report-notes",
] as const;
export type ContentCollection = (typeof CONTENT_COLLECTIONS)[number];

/**
 * One related link as the CMS sends it. A pasted GMS product, warning or page
 * arrives with its `type` and `ref`, and the site builds its own address from
 * those, so the pasted host never matters. Outside links must be plain HTTP(S).
 */
export const relatedLinkSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    category: z.enum([
      "forecast",
      "cap",
      "aviation",
      "bulletin",
      "publication",
      "article",
      "source",
    ]),
    url: z.string().max(2000),
    type: z.enum(["link", "product", "cap", "page"]).default("link"),
    ref: z.string().nullable().default(null),
    isMain: z.boolean().default(false),
  })
  .refine((link) => {
    if (link.type !== "link") return Boolean(link.ref);
    if (!URL.canParse(link.url)) return false;
    const url = new URL(link.url);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  });
export type RelatedLink = z.infer<typeof relatedLinkSchema>;

export const contentSchema = z.object({
  id: z.string(),
  collection: z.enum(CONTENT_COLLECTIONS),
  title: z.string(),
  slug: z.string(),
  kicker: z.string().nullable().optional(),
  summary: z.string().nullable(),
  /** Who wrote the post; null when there is no name to show (the card shows the office). */
  authorName: z.string().nullable().optional(),
  /** The author's role for the byline, e.g. "Duty forecaster" (desk posts). */
  authorRole: z.string().nullable().optional(),
  /** A desk post's type; older feeds send none, read as standard. */
  format: z.enum(["standard", "audio", "video", "chart"]).nullable().optional(),
  /** The audio or video share link of a desk post; played only on request. */
  mediaUrl: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  /** Plain words; `bodyMarkdown` carries the headings, lists and links. */
  body: z.string(),
  bodyMarkdown: z.string().optional(),
  imageUrl: z.string().nullable(),
  imageAlt: z.string().nullable().optional(),
  imageCredit: z.string().nullable().optional(),
  imageCaption: z.string().nullable().optional(),
  topics: z.array(z.string()).optional(),
  publishedAt: z.string().nullable().optional(),
  updatedAt: z.string(),
  relatedLinks: z.array(relatedLinkSchema).max(20).optional(),
  /** A desk post pinned right after the official cards (owner, 1 Nov 2026). Older feeds send none. */
  pinned: z.boolean().optional(),
  /** The issued product a desk post is based on ("Based on the ..."); older feeds send none. */
  basedOn: z
    .object({
      productId: z.string(),
      title: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /** The page's sharing image: the general social image, then the cover. */
  socialImageUrl: z.string().nullable().optional(),
  /** A FastAPI product whose live figures show beside the post. */
  linkedProduct: z
    .object({
      productId: z.string(),
      kind: z.string().nullable(),
      title: z.string().optional(),
    })
    .nullable()
    .optional(),
});
export type PublishedContent = z.infer<typeof contentSchema>;

export type ContentResult =
  | { status: "ok"; articles: PublishedContent[] }
  | { status: "unavailable"; articles: [] };

function cmsUrl(path: string) {
  return new URL(path, env.CMS_API_URL);
}
const requestOptions = () => ({
  cache: "no-store" as const,
  signal: AbortSignal.timeout(5000),
});

async function getContent(params: {
  slug?: string;
  collection?: ContentCollection;
}): Promise<ContentResult> {
  if (!env.CMS_API_URL) return { status: "unavailable", articles: [] };
  try {
    const url = cmsUrl("/api/public/articles");
    if (params.collection)
      url.searchParams.set("collection", params.collection);
    if (params.slug) url.searchParams.set("slug", params.slug);
    const response = await fetch(url, requestOptions());
    if (!response.ok) return { status: "unavailable", articles: [] };
    const parsed = z
      .object({ articles: z.array(contentSchema) })
      .safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-cms-contract");
      return { status: "unavailable", articles: [] };
    }
    return { status: "ok", articles: parsed.data.articles };
  } catch (error) {
    reportReadError(error, "gms-cms");
    return { status: "unavailable", articles: [] };
  }
}

/** Published articles, newest first; all three collections when none given. */
export const fetchPublishedContent = cache(function fetchPublishedContent(
  collection?: ContentCollection
): Promise<ContentResult> {
  return getContent({ collection });
});

export const fetchContentBySlug = cache(function fetchContentBySlug(
  slug: string
): Promise<ContentResult> {
  return getContent({ slug });
});

/** Topic labels; values mirror `TOPICS` in the CMS (`apps/web/cms/src/fields/common.ts`). */
export const TOPIC_LABELS: Record<string, string> = {
  tropical: "Hurricanes and tropical weather",
  rain: "Rain and flooding",
  heat: "Heat and sun",
  marine: "Sea and coast",
  climate: "Climate",
  sky: "Sky and space",
  safety: "Safety and preparedness",
  agriculture: "Farming and water",
  aviation: "Aviation",
  gms: "How GMS works",
};

const questionSchema = z.object({
  id: z.string(),
  question: z.string(),
  slug: z.string(),
  shortAnswer: z.string(),
  body: z.string(),
  topics: z.array(z.string()),
  checkedAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  updatedAt: z.string(),
  relatedLinks: contentSchema.shape.relatedLinks,
  related: z.array(
    z.object({
      collection: z.enum(["questions", "stories"]),
      title: z.string(),
      slug: z.string(),
    })
  ),
});
export type PublishedQuestion = z.infer<typeof questionSchema>;
export type QuestionsResult =
  | { status: "ok"; questions: PublishedQuestion[] }
  | { status: "unavailable"; questions: [] };

const QUESTION_PREFIX = /^questions\//u;

/** `questions/why-…` is served at `/explore/explained/why-…`. */
export const questionHref = (slug: string) =>
  `/explore/explained/${slug.replace(QUESTION_PREFIX, "")}`;

/** Where any related CMS item lives on the site. */
export const relatedHref = (item: PublishedQuestion["related"][number]) =>
  item.collection === "questions"
    ? questionHref(item.slug)
    : contentHref({ collection: item.collection, slug: item.slug });

export const fetchQuestions = cache(async function fetchQuestions(
  params: { slug?: string; topic?: string } = {}
): Promise<QuestionsResult> {
  const unavailable = { status: "unavailable" as const, questions: [] as [] };
  if (!env.CMS_API_URL) return unavailable;
  try {
    const url = cmsUrl("/api/public/questions");
    if (params.slug) url.searchParams.set("slug", params.slug);
    if (params.topic) url.searchParams.set("topic", params.topic);
    const response = await fetch(url, requestOptions());
    if (!response.ok) return unavailable;
    const parsed = z
      .object({ questions: z.array(questionSchema) })
      .safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-cms-questions-contract");
      return unavailable;
    }
    return { status: "ok", questions: parsed.data.questions };
  } catch (error) {
    reportReadError(error, "gms-cms-questions");
    return unavailable;
  }
});

const partSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), items: z.array(contentSchema) }),
  z.object({ status: z.literal("unavailable") }),
]);
const questionsPartSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), items: z.array(questionSchema) }),
  z.object({ status: z.literal("unavailable") }),
]);
/**
 * The duty forecaster's note, a live post of kind note in the CMS. `alertUrl`
 * is its CAP alert address for older CMS builds; newer ones also send the
 * note's related links, which the site shows as a card.
 */
const weatherNowSchema = z.object({
  note: z
    .object({
      text: z.string(),
      postedAt: z.string().nullable(),
      expiresAt: z.string(),
      alertUrl: z.string().nullable(),
      relatedLinks: z.array(relatedLinkSchema).max(20).optional(),
    })
    .nullable(),
});
export type WeatherNowContent = z.infer<typeof weatherNowSchema>;

const discoverSchema = z.object({
  today: z.string(),
  onThisDay: z
    .object({
      title: z.string(),
      day: z.number(),
      month: z.number(),
      year: z.number(),
      whatHappened: z.string(),
      imageUrl: z.string().nullable(),
      story: z.object({ title: z.string(), slug: z.string() }).nullable(),
    })
    .nullable(),
  quiz: z
    .object({
      title: z.string(),
      slug: z.string(),
      intro: z.string().nullable(),
      questionCount: z.number(),
    })
    .nullable(),
  fact: z
    .object({
      title: z.string(),
      fact: z.string(),
      source: z.string(),
      sourceUrl: z.string().nullable(),
    })
    .nullable(),
  skyNote: z.object({ title: z.string(), note: z.string() }).nullable(),
});
export type DiscoverContent = z.infer<typeof discoverSchema>;

const quizSchema = z.object({
  title: z.string(),
  slug: z.string(),
  intro: z.string().nullable(),
  questions: z.array(
    z.object({
      prompt: z.string(),
      options: z.array(z.string()).min(2),
      answer: z.number().int().min(0),
      explanation: z.string(),
    })
  ),
});
export type PublishedQuiz = z.infer<typeof quizSchema>;

const QUIZ_PREFIX = /^discover\//u;
/** `discover/can-you-…` is played at `/explore/quiz/can-you-…`. */
export const quizHref = (slug: string) =>
  `/explore/quiz/${slug.replace(QUIZ_PREFIX, "")}`;

/** Published quizzes with their questions; one when `slug` is given. */
export const fetchQuizzes = cache(async function fetchQuizzes(
  slug?: string
): Promise<{ status: "ok" | "unavailable"; quizzes: PublishedQuiz[] }> {
  const unavailable = { status: "unavailable" as const, quizzes: [] };
  if (!env.CMS_API_URL) return unavailable;
  try {
    const url = cmsUrl("/api/public/quizzes");
    if (slug) url.searchParams.set("slug", slug);
    const response = await fetch(url, requestOptions());
    if (!response.ok) return unavailable;
    const parsed = z
      .object({ quizzes: z.array(quizSchema) })
      .safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-cms-quizzes-contract");
      return unavailable;
    }
    return { status: "ok", quizzes: parsed.data.quizzes };
  } catch (error) {
    reportReadError(error, "gms-cms-quizzes");
    return unavailable;
  }
});

/** Editor wording for a home section; figures never come from the CMS. */
export interface SectionWords {
  intro?: string;
  kicker: string;
  title: string;
}

const wordsSchema = z.object({
  kicker: z.string().optional(),
  title: z.string().optional(),
  intro: z.string().optional(),
});
const livePostSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "update",
    "satellite",
    "radar",
    "wind",
    "seas",
    "video",
    "audio",
  ]),
  title: z.string(),
  text: z.string().nullable(),
  mediaUrl: z.string().nullable(),
  publishedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  /** Optional link under the post: its main link, else the first. */
  relatedLinks: z.array(relatedLinkSchema).max(20).optional(),
});
export type LivePost = z.infer<typeof livePostSchema>;

const readingSchema = z.object({
  collection: z.enum(["questions", "stories"]),
  title: z.string(),
  slug: z.string(),
});
export type ExploreReading = z.infer<typeof readingSchema>;

const cardPictureSchema = z.object({
  src: z.string().refine((src) => isCmsMediaUrl(src, env.CMS_API_URL)),
  alt: z.string().trim().min(1),
  credit: z.string().trim().min(1),
});
/** The CMS "Card pictures" showing now, one per kind of card. */
export type CardPictures = Partial<
  Record<CardPictureKind, z.infer<typeof cardPictureSchema>>
>;

/** Read one kind at a time: a bad picture must never take down the homepage. */
function readCardPictures(
  value: Partial<Record<string, unknown>>
): CardPictures {
  const pictures: CardPictures = {};
  for (const { key } of CARD_PICTURE_KINDS) {
    const parsed = cardPictureSchema.safeParse(value[key]);
    if (parsed.success) pictures[key] = parsed.data;
  }
  return pictures;
}

const homeSchema = z.object({
  deskUpdates: partSchema,
  stories: partSchema,
  questions: questionsPartSchema,
  weatherNow: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), items: weatherNowSchema }),
    z.object({ status: z.literal("unavailable") }),
  ]),
  discover: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), items: discoverSchema }),
    z.object({ status: z.literal("unavailable") }),
  ]),
  // Defaults keep an older CMS response valid.
  reportNotes: partSchema.default({ status: "unavailable" }),
  livePosts: z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("ok"), items: z.array(livePostSchema) }),
      z.object({ status: z.literal("unavailable") }),
    ])
    .default({ status: "unavailable" }),
  // Older CMS builds send none, and the site then shows its standard photos.
  cardPictures: z
    .record(z.string(), z.unknown())
    .catch({})
    .default({})
    .transform(readCardPictures),
  settings: z.object({
    discoverCards: z.array(z.string()),
    hiddenSections: z.array(z.string()),
    // Defaults keep an older CMS response valid.
    sectionCopy: z.record(z.string(), wordsSchema).default({}),
    exploreReading: z.record(z.string(), readingSchema).default({}),
  }),
});
type HomeSettings = z.infer<typeof homeSchema>["settings"];
export interface HomeContent {
  /** Absent when the CMS cannot be read. */
  cardPictures?: CardPictures;
  deskUpdates: ContentResult;
  /** Null when unavailable; the automatic sky card still shows. */
  discover: DiscoverContent | null;
  livePosts: { status: "ok" | "unavailable"; posts: LivePost[] };
  questions: QuestionsResult;
  reportNotes: ContentResult;
  settings: HomeSettings;
  stories: ContentResult;
  /** Null when unavailable; the site then uses the issued summary. */
  weatherNow: WeatherNowContent | null;
}

const UNAVAILABLE: ContentResult = { status: "unavailable", articles: [] };
const toResult = (part: z.infer<typeof partSchema>): ContentResult =>
  part.status === "ok" ? { status: "ok", articles: part.items } : UNAVAILABLE;
const ALL_DISCOVER_CARDS = ["sky", "on-this-day", "quiz", "fact"];

/**
 * Everything the homepage reads from the CMS, in one request. Each section
 * keeps its own state, so one failing part never hides the others.
 * Not shared between visitors: the forecaster's note or a live post can name a warning,
 * and must go when it ends.
 */
export const fetchHomeContent = cache(
  async (): Promise<HomeContent> =>
    (await readHomeContent()) ?? HOME_UNAVAILABLE
);

const HOME_UNAVAILABLE: HomeContent = {
  deskUpdates: UNAVAILABLE,
  stories: UNAVAILABLE,
  questions: { status: "unavailable", questions: [] },
  weatherNow: null,
  discover: null,
  reportNotes: UNAVAILABLE,
  livePosts: { status: "unavailable", posts: [] },
  settings: {
    discoverCards: ALL_DISCOVER_CARDS,
    hiddenSections: [],
    sectionCopy: {},
    exploreReading: {},
  },
};

/** Null when the CMS cannot be read. */
async function readHomeContent(): Promise<HomeContent | null> {
  if (!env.CMS_API_URL) return null;
  try {
    const response = await fetch(cmsUrl("/api/public/home"), requestOptions());
    if (!response.ok) return null;
    const parsed = homeSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-cms-home-contract");
      return null;
    }
    const { data } = parsed;
    return {
      deskUpdates: toResult(data.deskUpdates),
      stories: toResult(data.stories),
      questions:
        data.questions.status === "ok"
          ? { status: "ok", questions: data.questions.items }
          : { status: "unavailable", questions: [] },
      weatherNow:
        data.weatherNow.status === "ok" ? data.weatherNow.items : null,
      discover: data.discover.status === "ok" ? data.discover.items : null,
      reportNotes: toResult(data.reportNotes),
      livePosts:
        data.livePosts.status === "ok"
          ? { status: "ok", posts: data.livePosts.items }
          : { status: "unavailable", posts: [] },
      settings: data.settings,
      cardPictures: data.cardPictures,
    };
  } catch (error) {
    reportReadError(error, "gms-cms-home");
    return null;
  }
}

/** Whether editors have hidden a homepage section in the CMS. */
export async function isSectionHidden(key: HomeSectionKey): Promise<boolean> {
  const { settings } = await fetchHomeContent();
  return settings.hiddenSections.includes(key);
}

/** A section's wording: the editor's words where set, else the code's. */
export function sectionWords(
  settings: Pick<HomeSettings, "sectionCopy">,
  key: HomeSectionKey,
  defaults: SectionWords
): SectionWords {
  const words = settings.sectionCopy[key] ?? {};
  return {
    kicker: words.kicker || defaults.kicker,
    title: words.title || defaults.title,
    intro: words.intro || defaults.intro,
  };
}

/** Slug prefix (set by the CMS) and site route for each collection. */
const ROUTES: Record<ContentCollection, { prefix: string; base: string }> = {
  "desk-updates": { prefix: "updates/", base: "/explore/updates/" },
  stories: { prefix: "stories/", base: "/explore/news/" },
  "report-notes": { prefix: "reports/", base: "/explore/reports/" },
};

/** `stories/2026/09/x` → `/explore/news/2026/09/x`, and so on. */
export const contentHref = (
  content: Pick<PublishedContent, "collection" | "slug">
) => {
  const { prefix, base } = ROUTES[content.collection];
  return base + content.slug.replace(prefix, "");
};

/** The CMS slug for a route's path segments. */
export const contentSlug = (collection: ContentCollection, parts: string[]) =>
  ROUTES[collection].prefix + parts.join("/");

export { isOptimizableImage } from "@/lib/cms-images";
