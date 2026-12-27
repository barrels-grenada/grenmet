// Typed environment for the GAA corporate site. The only place that reads
// `process.env`. Hand-written like apps/web/commit: every value has a safe
// default and a bad value falls back to it. The build scripts import this file
// in Node, so it uses no path alias and only types that Node can strip.

export const DEFAULT_SITE_URL = "https://gaa.barrels.gd";
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);

function originOf(value: string | undefined, fallback: string): string {
  try {
    const url = new URL(value?.trim() || fallback);
    // "localhost:3060" parses too, as an address of the kind "localhost:".
    return WEB_PROTOCOLS.has(url.protocol) ? url.origin : fallback;
  } catch {
    return fallback;
  }
}

/** Off unless the value is exactly "true": a typing error publishes nothing. */
const isOn = (value: string | undefined) => value === "true";

/** Cloudflare Pages names the branch it builds. Any other build has no branch here. */
const isLiveBranch = (branch: string | undefined) =>
  !branch || branch === "main";

export interface GaaEnv {
  /** Search engines may list the site. Never on Pages from another branch than main. Off: noindex on every page, no sitemap. */
  readonly GAA_LAUNCHED: boolean;
  /** The careers page and every link to it. */
  readonly GAA_SHOW_CAREERS: boolean;
  /** The news pages and every link to them. Needs at least one article too. */
  readonly GAA_SHOW_NEWS: boolean;
  /** The tenders and notices page and every link to it. */
  readonly GAA_SHOW_TENDERS: boolean;
  /** Public origin, used for metadata, canonical links and the sitemap. */
  readonly GAA_SITE_URL: string;
}

export function parseEnv(source: Record<string, string | undefined>): GaaEnv {
  return {
    GAA_LAUNCHED:
      isOn(source.GAA_LAUNCHED) && isLiveBranch(source.CF_PAGES_BRANCH),
    GAA_SHOW_CAREERS: isOn(source.GAA_SHOW_CAREERS),
    GAA_SHOW_NEWS: isOn(source.GAA_SHOW_NEWS),
    GAA_SHOW_TENDERS: isOn(source.GAA_SHOW_TENDERS),
    GAA_SITE_URL: originOf(source.GAA_SITE_URL, DEFAULT_SITE_URL),
  };
}

export const env = parseEnv({
  CF_PAGES_BRANCH: process.env.CF_PAGES_BRANCH,
  GAA_LAUNCHED: process.env.GAA_LAUNCHED,
  GAA_SHOW_CAREERS: process.env.GAA_SHOW_CAREERS,
  GAA_SHOW_NEWS: process.env.GAA_SHOW_NEWS,
  GAA_SHOW_TENDERS: process.env.GAA_SHOW_TENDERS,
  GAA_SITE_URL: process.env.GAA_SITE_URL,
});

/** A Pages build of any branch but main, so staging: every page says it is a draft. */
export const isDraftBranch = (branch: string | undefined) =>
  !isLiveBranch(branch);

export const IS_DRAFT_SITE = isDraftBranch(process.env.CF_PAGES_BRANCH);
