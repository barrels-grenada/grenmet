/**
 * The staging response headers for GMS Pro Worker.
 *
 * Staging access is one Cloudflare Access gate over `*.staging.barrels.gd`, in
 * front of the Worker, so the Worker checks no credential. It only marks every
 * response noindex, like Traefik's `staging-noindex` middleware does on the
 * other staging hosts. `staging-worker.mjs` (the staging environment's entry
 * point only) applies it.
 */
export const STAGING_ROBOTS_TAG = "noindex, nofollow";

/** Adds the staging-only headers to a response, copying it (asset responses are immutable). */
export function withStagingHeaders(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set("X-Robots-Tag", STAGING_ROBOTS_TAG);
  return copy;
}
