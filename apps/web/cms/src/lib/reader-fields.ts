import type { Field, FieldAccess, PayloadRequest } from "payload";
import type { PUBLISH_KEYS } from "../access";
import { isWeatherStaff } from "./permissions";

export type EditorialSlug = keyof typeof PUBLISH_KEYS;

/**
 * The fields a signed-out request gets from a public post, besides `id` and
 * `updatedAt`: what a page shows just as it is saved. Every other field is for
 * signed-in staff, so a new one stays with them until it is listed here.
 *
 * What a public feed works out first (the body as plain text, the author's name,
 * related posts, the sharing picture) comes from that feed alone.
 */
export const READER_FIELDS: Record<EditorialSlug, readonly string[]> = {
  "desk-updates": [
    "title",
    "slug",
    "kind",
    "format",
    "mediaUrl",
    "authorRole",
    "pinned",
    "summary",
    "image",
    "imageCaption",
    "relatedLinks",
    "publishedAt",
  ],
  stories: [
    "title",
    "slug",
    "kicker",
    "kind",
    "summary",
    "image",
    "imageCaption",
    "topics",
    "relatedLinks",
    "publishedAt",
  ],
  "report-notes": [
    "title",
    "slug",
    "summary",
    "image",
    "imageCaption",
    "topics",
    "relatedLinks",
    "publishedAt",
  ],
  questions: [
    "question",
    "slug",
    "shortAnswer",
    "topics",
    "scienceCheck",
    "relatedLinks",
    "publishedAt",
  ],
  discover: [
    "type",
    "title",
    "slug",
    "day",
    "month",
    "year",
    "whatHappened",
    "intro",
    "questions",
    "fact",
    "source",
    "sourceUrl",
    "note",
    "image",
    "publishedAt",
  ],
  "live-posts": [
    "title",
    "kind",
    "text",
    "mediaUrl",
    "expiresAt",
    "relatedLinks",
    "publishedAt",
  ],
};

/**
 * Request context of a read by one of the public feeds. Only server code can set it:
 * Payload starts each web request with an empty context.
 */
const PUBLIC_FEED = "publicFeed";

/**
 * How a public feed reads: only the posts a signed-out request may have, with the
 * fields the feed needs to choose, order and shape them. Send readers the shaped
 * answer, never the post itself. The read rule goes by the current time, so a feed
 * asked about another moment gets only the posts that are public now as well.
 */
export const feedRead = () => ({
  context: { [PUBLIC_FEED]: true },
  overrideAccess: false as const,
});

export const isFeedRead = (req: PayloadRequest): boolean =>
  req.context?.[PUBLIC_FEED] === true;

const staffOrFeed: FieldAccess = ({ req }) =>
  isWeatherStaff(req.user) || isFeedRead(req);

/** Gives every field of a collection that is not in `READER_FIELDS` to staff and the feeds. */
export function limitReaderFields(
  slug: EditorialSlug,
  fields: Field[]
): Field[] {
  return fields.map((field): Field => {
    if (field.type === "row")
      return { ...field, fields: limitReaderFields(slug, field.fields) };
    if (field.type === "ui") return field;
    // Tabs and other containers without a name would let their fields through unchecked.
    if (!("name" in field))
      throw new Error(
        `Add ${field.type} fields to limitReaderFields (${slug})`
      );
    if (READER_FIELDS[slug].includes(field.name)) return field;
    const own = field.access?.read;
    return {
      ...field,
      access: {
        ...field.access,
        read: own
          ? async (args) => staffOrFeed(args) && (await own(args))
          : staffOrFeed,
      },
    } as Field;
  });
}
