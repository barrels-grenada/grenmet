// Typed environment for Learn. The only place that reads `process.env`.
// Every value has a safe default and a bad value falls back to it.

const DEFAULT_SITE_URL = "https://learn.barrels.gd";
const DEFAULT_AUTH_URL = "https://auth.barrels.gd";
const AUTH_LABEL = "//auth.";
export const APP_NAME = "learn";

function originOf(value: string | undefined, fallback: string): string {
  const raw = value?.trim() || fallback;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : fallback;
  } catch {
    return fallback;
  }
}

/** Off unless the value is exactly "true": a typing error publishes nothing. */
const isOn = (value: string | undefined) => value === "true";

/** Cloudflare Pages names the branch it builds: any but `main` is a test copy. */
const isTestBranch = (branch: string | undefined) =>
  Boolean(branch) && branch !== "main";

export interface LearnEnv {
  /** The account app, for the menu of a signed-in visitor. */
  readonly ACCOUNT_APP_URL: string;
  /** The shared sign-in origin (ADR-0086). */
  readonly AUTH_APP_URL: string;
  /** Public origin of this site, for metadata and the sign-in return address. */
  readonly LEARN_SITE_URL: string;
  /**
   * The Digital Grenada game and every link to it. On for `next dev` and for
   * Pages test copies (staging). Off on live, and in any other build, until
   * `LEARN_SHOW_ISLAND` is "true": the owner reviews its questions first.
   */
  readonly SHOW_ISLAND: boolean;
}

/** The game's page is `page.island.tsx`: a route only when this lists it. */
export function pageExtensions(showIsland: boolean): string[] {
  return showIsland ? ["island.tsx", "tsx", "ts"] : ["tsx", "ts"];
}

export function parseEnv(source: Record<string, string | undefined>): LearnEnv {
  const auth = originOf(source.NEXT_PUBLIC_AUTH_APP_URL, DEFAULT_AUTH_URL);
  return {
    // Always beside the sign-in site, so a staging copy never links to live. On a
    // developer's machine it is the sign-in site itself, which goes on to it.
    ACCOUNT_APP_URL: auth.replace(AUTH_LABEL, "//account."),
    AUTH_APP_URL: auth,
    LEARN_SITE_URL: originOf(source.LEARN_SITE_URL, DEFAULT_SITE_URL),
    SHOW_ISLAND:
      isOn(source.LEARN_SHOW_ISLAND) ||
      isTestBranch(source.CF_PAGES_BRANCH) ||
      (source.NODE_ENV === "development" && !source.CF_PAGES_BRANCH),
  };
}

// Literal reads so the build can inline the public value.
export const env = parseEnv({
  CF_PAGES_BRANCH: process.env.CF_PAGES_BRANCH,
  LEARN_SHOW_ISLAND: process.env.LEARN_SHOW_ISLAND,
  NODE_ENV: process.env.NODE_ENV,
  LEARN_SITE_URL: process.env.LEARN_SITE_URL,
  NEXT_PUBLIC_AUTH_APP_URL: process.env.NEXT_PUBLIC_AUTH_APP_URL,
});

/**
 * Where the header's Sign in link goes: the shared front door
 * (auth.barrels.gd), told which app asks and where to come back to. Same
 * query shape as `buildSharedSignInUrl` in `@barrelsgd/auth`, which needs a
 * server and so cannot run on this static site.
 */
export function signInUrl(config: LearnEnv, returnPath = "/"): string {
  const url = new URL(config.AUTH_APP_URL);
  url.searchParams.set("app", APP_NAME);
  url.searchParams.set(
    "returnTo",
    new URL(returnPath, config.LEARN_SITE_URL).toString()
  );
  return url.toString();
}
