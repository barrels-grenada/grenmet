import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The GMS Admin (portal) redirects its /cap/* pages here during the cutover
 * (apps/web/gaa-admin/src/lib/cap-desk-paths.ts). Each target must be a real desk
 * page, or a portal user lands on a 404. The list mirrors that file's targets.
 */
const PORTAL_REDIRECT_TARGETS = [
  "/desk",
  "/desk/new",
  "/desk/alerts/[id]",
  "/desk/alerts/by-identifier/[identifier]",
  "/desk/areas",
  "/desk/audit",
  "/desk/feeds",
  "/desk/import",
  "/desk/integrations",
  "/desk/profiles",
  "/desk/settings",
];

describe("portal redirect targets", () => {
  it.each(PORTAL_REDIRECT_TARGETS)("%s has a page", (route) => {
    // This file sits in src/app/desk, so ".." is the app directory.
    const file = path.resolve(
      import.meta.dirname,
      "..",
      route.slice(1),
      "page.tsx"
    );
    expect(existsSync(file), file).toBe(true);
  });
});
