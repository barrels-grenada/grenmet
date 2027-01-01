import type { CardPictureKind } from "@barrelsgd/gms/card-pictures";
import { CARD_PICTURE_KINDS } from "@barrelsgd/gms/card-pictures";
import type {
  DateFieldValidation,
  Payload,
  PayloadRequest,
  TextFieldSingleValidation,
} from "payload";
import { date, text as textField } from "payload/shared";
import { PUBLISHED } from "./publication-status";
import { isOnSite } from "./publication-window";

type Doc = Record<string, unknown>;

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

interface Siblings {
  image?: unknown;
  showFrom?: unknown;
}

/** A picture needs to be an image with a text description (its Alt text). */
export async function checkPicture(
  value: unknown,
  { req }: { req: PayloadRequest }
): Promise<true | string> {
  if (!value) return true;
  const id = typeof value === "object" ? (value as { id?: unknown }).id : value;
  if (typeof id !== "number" && typeof id !== "string")
    return "Choose a picture from the media library.";
  const media = (await req.payload.findByID({
    collection: "media",
    id,
    depth: 1,
    disableErrors: true,
    req,
  })) as unknown as Doc | null;
  if (!media) return "That picture is no longer in the media library.";
  // This validate replaces the built-in one, so filterOptions is checked here.
  const slug = (media.tenant as { slug?: unknown } | null | undefined)?.slug;
  if (slug && slug !== "gms")
    return "Choose one of the weather service's pictures.";
  if (!text(media.mimeType).startsWith("image/"))
    return "Choose an image, not a document or a video.";
  return text(media.alt)
    ? true
    : "Give this picture Alt text in the media library first.";
}

/**
 * A custom `validate` replaces Payload's own, so each of these runs the
 * built-in check first (the length limit, a real date).
 */
export const checkPictureCredit: TextFieldSingleValidation = (
  value,
  options
) => {
  const { image } = (options.siblingData ?? {}) as Siblings;
  if (image && !text(value)) return "Add the credit for this picture.";
  return textField(value, options);
};

const time = (value: unknown) =>
  typeof value === "string" || value instanceof Date
    ? new Date(value).getTime()
    : Number.NaN;

export const checkShowUntil: DateFieldValidation = async (value, options) => {
  const own = await date(value, options);
  if (own !== true) return own;
  const { showFrom } = (options.siblingData ?? {}) as Siblings;
  return time(value) <= time(showFrom)
    ? "Show until must be after Show from."
    : true;
};

export interface PublicCardPicture {
  alt: string;
  credit: string;
  src: string;
}
export type PublicCardPictures = Partial<
  Record<CardPictureKind, PublicCardPicture>
>;

/** The pictures showing at `now`, complete ones only; no staff fields. */
export function toCardPictures(
  global: Doc,
  now: Date = new Date()
): PublicCardPictures {
  const pictures: PublicCardPictures = {};
  for (const { key } of CARD_PICTURE_KINDS) {
    const entry = (global[key] ?? {}) as Doc;
    const media = (entry.image ?? {}) as Doc;
    const picture = {
      alt: text(media.alt),
      credit: text(entry.credit),
      src: text(media.url),
    };
    // The file can be replaced after the card picture was saved.
    const isImage = text(media.mimeType).startsWith("image/");
    const showing = isOnSite(
      {
        status: PUBLISHED,
        publishAt: entry.showFrom,
        unpublishAt: entry.showUntil,
      },
      now
    );
    if (showing && isImage && picture.alt && picture.credit && picture.src)
      pictures[key] = picture;
  }
  return pictures;
}

/**
 * Read with access overridden because the global itself is staff-only (it holds
 * the schedule); `toCardPictures` is the public shape. Only the schedule is
 * private: an uploaded file is public in the media library straight away.
 */
export async function findCardPictures(
  payload: Payload,
  now: Date = new Date()
): Promise<PublicCardPictures> {
  const global = await payload.findGlobal({
    slug: "card-pictures",
    depth: 1,
    overrideAccess: true,
  });
  return toCardPictures(global as unknown as Doc, now);
}
