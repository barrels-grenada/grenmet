/** Published Grenada Signal items, as signal.barrels.gd is built from them. */
import type { Payload } from "payload";
import { bodyToMarkdown } from "./lexical";
import { publishedWhere } from "./publication-window";
import { feedRead } from "./reader-fields";

export const SIGNAL_KINDS = {
  briefs: { collection: "signal-briefs", sort: "-date" },
  stories: { collection: "signal-stories", sort: "-publishedAt" },
} as const;
export type SignalKind = keyof typeof SIGNAL_KINDS;
export const isSignalKind = (value: string | null): value is SignalKind =>
  Boolean(value && Object.hasOwn(SIGNAL_KINDS, value));

/** A build reads every page, to have the whole archive. */
export const SIGNAL_PAGE_SIZE = 100;

type Doc = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "");

/** What both kinds show; never staff or workflow fields. */
const shared = (doc: Doc) => ({
  slug: text(doc.slug),
  title: text(doc.title),
  dek: text(doc.dek),
  bodyMarkdown: bodyToMarkdown(doc.body),
  publishedAt: (doc.publishedAt as string | undefined) ?? null,
  updatedAt: text(doc.updatedAt),
});

function toPicture(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const { url, alt, credit, caption, sourceUrl, licenceName, licenceUrl } =
    value as Doc;
  const optional = (field: unknown) => (field ? text(field) : null);
  return typeof url === "string"
    ? {
        url,
        alt: text(alt),
        credit: optional(credit),
        caption: optional(caption),
        sourceUrl: optional(sourceUrl),
        licence:
          licenceName && licenceUrl
            ? { label: text(licenceName), url: text(licenceUrl) }
            : null,
      }
    : null;
}

export const toSignalStory = (doc: Doc) => ({
  ...shared(doc),
  section: text(doc.section),
  byline: text(doc.byline),
  tags: Array.isArray(doc.tags) ? (doc.tags as string[]) : [],
  sources: (Array.isArray(doc.sources) ? (doc.sources as Doc[]) : []).map(
    ({ label, url }) => ({ label: text(label), url: text(url) })
  ),
  picture: toPicture(doc.heroImage),
});

export const toSignalBrief = (doc: Doc) => ({
  ...shared(doc),
  // The day picked in the editor, which is also the brief's address.
  date: text(doc.date).slice(0, 10),
  presenter: text(doc.presenter),
});

export async function findSignal(
  payload: Payload,
  kind: SignalKind,
  { now = new Date(), page = 1 }: { now?: Date; page?: number } = {}
) {
  const { collection, sort } = SIGNAL_KINDS[kind];
  const result = await payload.find({
    collection,
    ...feedRead(),
    depth: 1,
    limit: SIGNAL_PAGE_SIZE,
    page,
    sort: [sort, "id"],
    where: { and: publishedWhere(now) },
  });
  const shape = kind === "stories" ? toSignalStory : toSignalBrief;
  return {
    items: result.docs.map((doc) => shape(doc as unknown as Doc)),
    nextPage: result.nextPage ?? null,
  };
}
