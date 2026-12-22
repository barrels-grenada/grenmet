// Safe in Server and Client Components; cms.ts itself is server-only.

/**
 * Media files on the production CMS. Keep in step with
 * `images.remotePatterns` in next.config.ts. The staging CMS is behind basic
 * auth, which the server-side optimiser cannot pass, so staging media loads
 * directly in the browser.
 */
const CMS_MEDIA = /^https:\/\/cms\.barrels\.gd\/api\/media\/file\//u;

/**
 * Next resizes and caches images only from hosts listed in next.config. CMS
 * media goes through it so a thumbnail downloads at its shown size, not the
 * uploaded original (issue #1233). Anything else, such as a local CMS in
 * development, loads directly.
 */
export const isOptimizableImage = (src: string) =>
  src.startsWith("/") ||
  src.startsWith("https://images.unsplash.com/") ||
  CMS_MEDIA.test(src);

const MEDIA_PATH = "/api/media/file/";
/** The production and staging CMS addresses that media links are built from. */
const CMS_ORIGINS = [
  "https://cms.barrels.gd",
  "https://cms.staging.barrels.gd",
];

/**
 * True for a media file on the CMS: its public address, or the address this
 * server reads it from (the same one in development).
 */
export function isCmsMediaUrl(src: string, cmsApiUrl: string | undefined) {
  if (!URL.canParse(src)) return false;
  const url = new URL(src);
  const origins = cmsApiUrl
    ? [...CMS_ORIGINS, new URL(cmsApiUrl).origin]
    : CMS_ORIGINS;
  return origins.includes(url.origin) && url.pathname.startsWith(MEDIA_PATH);
}
