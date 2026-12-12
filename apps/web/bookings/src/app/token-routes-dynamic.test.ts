import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Private links carry a secret in the path. A page that reads only its params
// could be prerendered, and on Cloudflare Workers cached per token in R2, so
// every token route must opt out explicitly.
const FORCE_DYNAMIC = 'export const dynamic = "force-dynamic";';
const TOKEN_ROUTES = [
  "[slug]/booking/[token]/page.tsx",
  "[slug]/booking/[token]/ics/route.ts",
  "reminders/stop/[token]/page.tsx",
  "waitlist/leave/[token]/page.tsx",
];

describe("token routes", () => {
  it.each(TOKEN_ROUTES)("%s is force-dynamic", (route) => {
    const source = readFileSync(join(import.meta.dirname, route), "utf8");
    expect(source).toContain(FORCE_DYNAMIC);
  });
});
