// A test copy of this site must never lead to the client's real booking page.
// Cloudflare Pages names the branch it builds; every branch but `main` is a
// test copy. Its finished files get the demo studio on the staging bookings
// site (apps/api/fastapi/scripts/seed_staging_demo.py) in place of the real
// address. The live build and a local build are not touched.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

export const TEST_BOOKING_URL =
  "https://bookings.staging.barrels.gd/demo-glow-studio";

// The studio's Acuity page, any path, and its page on the live bookings site.
const REAL_BOOKING =
  /https:\/\/(?:babydollgnd\.as\.me|bookings\.barrels\.gd\/babydoll-beauty-bar)(?:\/[\w-]+)*/gu;
const TEXT_FILES = new Set([".html", ".js", ".json", ".txt", ".xml", ""]);

export const isTestCopy = (branch) => Boolean(branch) && branch !== "main";

export const withTestBooking = (text) =>
  text.replace(REAL_BOOKING, TEST_BOOKING_URL);

/** Rewrites the built site in `directory`; returns how many files changed. */
export function rewriteTestCopy(directory, branch) {
  if (!isTestCopy(branch)) return 0;
  let changed = 0;
  const files = readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  });
  for (const file of files) {
    if (!(file.isFile() && TEXT_FILES.has(extname(file.name)))) continue;
    const path = join(file.parentPath, file.name);
    const text = readFileSync(path, "utf8");
    const next = withTestBooking(text);
    if (next === text) continue;
    writeFileSync(path, next);
    changed += 1;
  }
  // Nothing found means the real address changed and this file did not follow.
  if (changed === 0)
    throw new Error("Test copy: no booking address found to replace");
  return changed;
}
