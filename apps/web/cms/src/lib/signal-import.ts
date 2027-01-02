/**
 * Brings the stories kept as files in `apps/web/signal/content` into the CMS, as
 * drafts for a person to review. Run by `scripts/import-signal.ts`.
 */
import {
  convertMarkdownToLexical,
  editorConfigFactory,
} from "@payloadcms/richtext-lexical";
import type { Payload } from "payload";
import type { User } from "../payload-types";
import { tenantIds } from "./tenants";

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u;
const FIELD = /^(\w+):\s*(.*)$/u;

/**
 * The one-line fields of a file's front matter, each a JSON value or plain text.
 * That is how every sourced story is written; the invented samples, which use
 * longer YAML, are not imported.
 */
export function parseStory(source: string) {
  const [, head = "", body = ""] = FRONT_MATTER.exec(source) ?? [];
  const fields: Record<string, unknown> = {};
  for (const line of head.split("\n")) {
    const [, key, raw] = FIELD.exec(line.trimEnd()) ?? [];
    if (!(key && raw)) continue;
    try {
      fields[key] = JSON.parse(raw);
    } catch {
      fields[key] = raw;
    }
  }
  return { fields, body: body.trim() };
}

/** The archive photo the site shows at an address (apps/web/signal). */
export interface StoryPhoto {
  alt: string;
  caption: string;
  credit: string;
  filePath: string;
  license?: { label: string; url: string };
  source: string;
}

export interface StoryFile {
  /** The section folder, or "briefs". */
  folder: string;
  /** The file's name without `.mdx`: the end of the story's address. */
  name: string;
  source: string;
}

/** Noon, so that the day stays the same in Grenada. */
const noon = (day: unknown) => `${String(day)}T12:00:00.000Z`;

/** The media item for a photo, added once however many stories use it. */
async function photoId(
  payload: Payload,
  user: User,
  tenant: number,
  photo: StoryPhoto
): Promise<number> {
  const { docs } = await payload.find({
    collection: "media",
    depth: 0,
    limit: 1,
    overrideAccess: true,
    where: {
      and: [
        { tenant: { equals: tenant } },
        { sourceUrl: { equals: photo.source } },
      ],
    },
  });
  if (docs[0]) return Number(docs[0].id);
  const created = await payload.create({
    collection: "media",
    filePath: photo.filePath,
    overrideAccess: true,
    user: { ...user, collection: "users" },
    data: {
      tenant,
      alt: photo.alt,
      caption: photo.caption,
      credit: photo.credit,
      sourceUrl: photo.source,
      licenceName: photo.license?.label,
      licenceUrl: photo.license?.url,
    },
  });
  return Number(created.id);
}

/**
 * The import writes picture files where this machine keeps media. Records that
 * reach the CMS's database without their files would stop Signal's build once
 * published, so the folder must be named.
 */
export function requireMediaFolder(folder: string | undefined): void {
  if (!folder)
    throw new Error("Set CMS_MEDIA_DIR to the CMS's own media folder.");
}

/**
 * Adds what is not there yet; samples are left out. A story already there is not
 * touched, so a picture an editor removed stays removed. Returns the new addresses.
 */
export async function importSignal(
  payload: Payload,
  user: User,
  files: StoryFile[],
  photos: Record<string, StoryPhoto> = {}
): Promise<string[]> {
  const editorConfig = await editorConfigFactory.default({
    config: payload.config,
  });
  const tenant = (await tenantIds(payload)).signal;
  const added: string[] = [];
  for (const { folder, name, source } of files) {
    const { fields, body } = parseStory(source);
    if (fields.reviewStatus !== "editorial-preview") continue;
    const brief = folder === "briefs";
    const collection = brief ? "signal-briefs" : "signal-stories";
    // The address readers already have.
    const address = brief ? name : `${folder}/${name}`;
    const found = await payload.count({
      collection,
      overrideAccess: true,
      where: { slug: { equals: address } },
    });
    if (found.totalDocs > 0) continue;
    const photo = brief ? undefined : photos[address];
    const heroImage = photo && (await photoId(payload, user, tenant, photo));
    await payload.create({
      collection,
      context: { address },
      draft: false,
      overrideAccess: true,
      user: { ...user, collection: "users" },
      data: {
        tenant,
        status: "draft",
        title: fields.title,
        dek: fields.dek,
        body: convertMarkdownToLexical({ editorConfig, markdown: body }),
        ...(brief
          ? { date: noon(fields.date), presenter: fields.presenter }
          : {
              section: folder,
              byline: fields.author,
              publishedAt: noon(fields.publishedAt),
              sources: fields.sources ?? [],
              tags: fields.tags ?? [],
              heroImage,
            }),
      } as never,
    });
    added.push(address);
  }
  return added;
}
