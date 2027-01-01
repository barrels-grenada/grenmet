/**
 * Imports Signal's file-based stories into the CMS as drafts. Idempotent: an
 * address that is already there is skipped. Nothing is published.
 *
 *   SIGNAL_IMPORT_AS=you@example.com node --env-file-if-exists=.env.local \
 *     node_modules/payload/bin.js run scripts/import-signal.ts   (in apps/web/cms)
 *
 * The person named must have signed in to the CMS once; they become the author.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPayload } from "payload";
import type { StoryFile } from "../src/lib/signal-import";
import { importSignal } from "../src/lib/signal-import";
import config from "../src/payload.config";

const content = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../signal/content"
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
const added = await importSignal(payload, user, files);
payload.logger.info(`Imported ${added.length} drafts: ${added.join(", ")}`);
process.exit(0);
