/**
 * Cache-Control of what people need during a storm. Runbook:
 * docs/operations/cloudflare-storm-cache.md.
 *
 * Cloudflare serves the last good copy during an outage (`stale-if-error`) only
 * without `s-maxage`, `must-revalidate` and `proxy-revalidate`. Never add one here.
 * Never use a public value for a signed-in or personal answer.
 */

/**
 * Warning pages: no copy anywhere, so a cancelled warning can't come back from the
 * browser. Cloudflare keeps no HTML pages either (the runbook says why).
 */
export const WARNING_PAGE_CACHE_CONTROL = "private, no-store";

/**
 * Satellite and other imagery: about a minute at Cloudflare (owner decision,
 * 15 Nov 2026), and for up to a day while the origin fails. The page beside the
 * picture says when it was taken.
 */
export const IMAGERY_CACHE_CONTROL =
  "public, max-age=60, stale-while-revalidate=60, stale-if-error=86400";
