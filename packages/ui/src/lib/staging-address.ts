/**
 * One rule for links between Barrels apps: a site that is not live links to the
 * staging copy of another app, never to the live app, where a tester could
 * book, buy or send something real.
 *
 * Plain code with no imports: build scripts load this file in Node.
 */
const HOME = "barrels.staging.barrels.gd";
// One label at most before barrels.gd, so a staging address never matches.
const LIVE_ADDRESS =
  /https:\/\/(?:([a-z0-9-]+)\.)?barrels\.gd(?![\w-]|\.\w)/giu;
// A client's site outside barrels.gd; its test copy books at a demo studio.
const BABYDOLL = /https:\/\/(?:www\.)?babydollbeautybar\.com(?![\w-]|\.\w)/giu;
// The status page has no staging copy; it only shows the live services.
const NO_STAGING_COPY = new Set(["staging", "status"]);

/**
 * Whether Cloudflare Pages builds a test copy: `CF_PAGES_BRANCH` names any
 * branch but `main`. A build with no branch (local) is not one.
 */
export function isTestCopy(branch: string | undefined): boolean {
  return Boolean(branch) && branch !== "main";
}

/** Whether an address is on `staging.barrels.gd`. */
export function isStagingAddress(address: string | undefined): boolean {
  return (
    address !== undefined &&
    URL.canParse(address) &&
    new URL(address).hostname.endsWith(".staging.barrels.gd")
  );
}

/** The text (an address, a page, a script) with every live app address on staging. */
export function withStagingAddresses(text: string): string {
  return text
    .replace(BABYDOLL, "https://babydoll.staging.barrels.gd")
    .replace(LIVE_ADDRESS, (address, label?: string) => {
      const name = label?.toLowerCase();
      if (name === undefined || name === "www") return `https://${HOME}`;
      return NO_STAGING_COPY.has(name)
        ? address
        : `https://${name}.staging.barrels.gd`;
    });
}

/** `address` in the environment of `own`, the site's own address. */
export function sameEnvironment(
  address: string,
  own: string | undefined
): string {
  return isStagingAddress(own) ? withStagingAddresses(address) : address;
}
