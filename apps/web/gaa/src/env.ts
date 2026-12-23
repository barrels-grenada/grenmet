// Typed environment for the GAA corporate site. The only place that reads
// `process.env`. Hand-written like apps/web/commit: the value has a safe
// default and a bad value falls back to it.

const DEFAULT_SITE_URL = "https://gaa.barrels.gd";

function originOf(value: string | undefined, fallback: string): string {
  const raw = value?.trim() || fallback;
  try {
    return new URL(raw).origin;
  } catch {
    return fallback;
  }
}

export interface GaaEnv {
  /** Public origin, used for metadata, canonical links and the sitemap. */
  readonly GAA_SITE_URL: string;
}

export function parseEnv(source: Record<string, string | undefined>): GaaEnv {
  return { GAA_SITE_URL: originOf(source.GAA_SITE_URL, DEFAULT_SITE_URL) };
}

export const env = parseEnv({ GAA_SITE_URL: process.env.GAA_SITE_URL });
