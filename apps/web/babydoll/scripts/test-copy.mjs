// A test copy of this site must never lead to the client's real booking page.
// The finished files of a test copy get the demo studio on the staging bookings
// site (apps/api/fastapi/scripts/seed_staging_demo.py) in place of the real
// address. The live build and a local build are not touched (isTestCopy).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import {
  isTestCopy,
  withStagingAddresses,
} from "../../../../packages/ui/src/lib/staging-address.ts";

export const TEST_BOOKING_URL =
  "https://bookings.staging.barrels.gd/demo-glow-studio";

// The studio's Acuity page, any path, and its page on the live bookings site.
const REAL_BOOKING =
  /https:\/\/(?:babydollgnd\.as\.me|bookings\.barrels\.gd\/babydoll-beauty-bar)(?:\/[\w-]+)*/gu;
const TEXT_FILES = new Set([".html", ".js", ".json", ".txt", ".xml", ""]);

export const withTestBooking = (text) =>
  text.replace(REAL_BOOKING, TEST_BOOKING_URL);

/** Rewrites the built site in `directory`, its link to barrels.gd included. */
export function rewriteTestCopy(directory, branch) {
  if (!isTestCopy(branch)) return;
  const replaced = [];
  const files = readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  });
  for (const file of files) {
    if (!(file.isFile() && TEXT_FILES.has(extname(file.name)))) continue;
    const path = join(file.parentPath, file.name);
    const text = readFileSync(path, "utf8");
    const next = withTestBooking(text);
    if (next !== text) replaced.push(file.name);
    writeFileSync(path, withStagingAddresses(next));
  }
  // The pages and the /book redirect each hold the address. One without it means
  // that its address changed and this file did not follow.
  const missing = [
    replaced.some((name) => name.endsWith(".html")) ? "" : "the pages",
    replaced.includes("_redirects") ? "" : "_redirects",
  ].filter(Boolean);
  if (missing.length > 0)
    throw new Error(
      `Test copy: no booking address found to replace in ${missing.join(" and ")}`
    );
}
