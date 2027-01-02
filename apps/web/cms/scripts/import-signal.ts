/**
 * Imports Signal's file-based stories into the CMS as drafts, each with the photo
 * the site shows for it. Idempotent: an address that is already there is skipped,
 * and one photo is added once. Nothing is published.
 *
 *   SIGNAL_IMPORT_AS=you@example.com CMS_MEDIA_DIR=media node --env-file-if-exists=.env.local \
 *     node_modules/payload/bin.js run scripts/import-signal.ts   (in apps/web/cms)
 *
 * The person named must have signed in to the CMS once; they become the author.
 * On a server: docs/web/cms-reference.md.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getPayload } from "payload";
import type { StoryFile, StoryPhoto } from "../src/lib/signal-import";
import { importSignal } from "../src/lib/signal-import";
import config from "../src/payload.config";

const content = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../signal/content"
);

// Read by path: the CMS image builds without the Signal app, and this script is
// type-checked with it.
const { STORY_IMAGES } = (await import(
  pathToFileURL(path.join(content, "../src/lib/story-images.ts")).href
)) as {
  STORY_IMAGES: Record<string, Omit<StoryPhoto, "filePath"> & { src: string }>;
};
const photos = Object.fromEntries(
  Object.entries(STORY_IMAGES).map(([address, { src, ...photo }]) => [
    address,
    { ...photo, filePath: path.join(content, "../public", src) },
  ])
);

const files: StoryFile[] = [];
for (const entry of await readdir(content, { recursive: true })) {
  if (!entry.endsWith(".mdx")) continue;
  files.push({
    folder: path.dirname(entry),
    name: path.basename(entry, ".mdx"),
    source: await readFile(path.join(content, entry), "utf8"),
  });
}

// The pictures are written where this machine keeps media. Records that reach the
// CMS's database without their files would stop Signal's build once published.
if (!process.env.CMS_MEDIA_DIR)
  throw new Error("Set CMS_MEDIA_DIR to the CMS's own media folder.");

const payload = await getPayload({ config });
const { docs } = await payload.find({
  collection: "users",
  limit: 1,
  overrideAccess: true,
  where: { email: { equals: process.env.SIGNAL_IMPORT_AS ?? "" } },
});
const user = docs[0];
if (!user)
  throw new Error(
    "Set SIGNAL_IMPORT_AS to the email of somebody who has signed in."
  );
const added = await importSignal(payload, user, files, photos);
payload.logger.info(`Imported ${added.length} drafts: ${added.join(", ")}`);
process.exit(0);
