import {
  DOCS_HOME,
  DOCS_SEARCH,
  MBIA_CONTACT,
  MBIA_HOME,
  SIGN_IN_NOT_FINISHED,
  SIGN_IN_PREFIX,
  SIGNAL_ABOUT,
  SIGNAL_HOME,
} from "./app-words.ts";

/**
 * The maintained public sites the read-only smoke covers (#2903, checklist
 * point 5 of #2872). The one place their hosts live.
 *
 * - "staging": a Docker-stack app; the host is `<app>.<STAGING_DOMAIN>`, so the
 *   run follows the staging pipeline (docs/ports.md, "Served by the
 *   DigitalOcean stack").
 * - "pages": a Cloudflare Pages site with no staging host (docs/ports.md,
 *   "Hosted on Cloudflare Pages"); production is read, GET only. These run
 *   in the non-gating production-sites job, never in the release gate (#3306),
 *   and match on the page title and the main landmark, not on copy.
 */
export interface SitePage {
  /** Required response content type for a non-HTML resource. */
  contentType?: RegExp;
  /** The level-1 heading; omitted for a non-HTML resource. */
  heading?: RegExp;
  path: string;
  /**
   * The page title, for the production Pages sites. A title carries the site
   * name, not marketing copy, so a copy change does not break the check (#3306).
   */
  title?: RegExp;
}

export type SiteHost =
  | { kind: "staging"; app: string }
  | { kind: "pages"; origin: string };

export interface Site {
  home: SitePage;
  host: SiteHost;
  inner: SitePage;
  name: string;
}

export const SITES: Site[] = [
  {
    name: "barrels.gd",
    host: { kind: "pages", origin: "https://barrels.gd" },
    home: { path: "/", title: /barrels/iu },
    inner: { path: "/services/", title: /barrels grenada/iu },
  },
  {
    name: "Commit",
    host: { kind: "pages", origin: "https://commit.barrels.gd" },
    home: { path: "/", title: /commit/iu },
    // Commit is one page; its other public page is the feed.
    inner: { path: "/feed.xml", contentType: /xml/iu },
  },
  {
    name: "Babydoll",
    host: { kind: "pages", origin: "https://babydollbeautybar.com" },
    home: { path: "/", title: /babydoll beauty bar/iu },
    inner: { path: "/services", title: /babydoll beauty bar/iu },
  },
  {
    name: "docs",
    host: { kind: "staging", app: "docs" },
    // docs.barrels.gd carries Barrels documentation only; the GMS guides moved
    // to gms.barrels.gd/docs and their old paths 301 there (#2908).
    home: { path: "/", heading: DOCS_HOME },
    inner: { path: "/search", heading: DOCS_SEARCH },
  },
  {
    // "/admin" sends a signed-out visitor on to the Barrels sign-in; the CMS's own
    // page shows only when a sign-in did not finish.
    name: "CMS",
    host: { kind: "staging", app: "cms" },
    home: { path: "/admin", heading: SIGN_IN_PREFIX },
    inner: {
      path: "/signin?sign_in=expired",
      heading: SIGN_IN_NOT_FINISHED,
    },
  },
  {
    name: "Elections",
    host: { kind: "pages", origin: "https://elections.barrels.gd" },
    home: { path: "/", title: /elections grenada/iu },
    inner: { path: "/learn", title: /elections grenada/iu },
  },
  {
    name: "MBIA",
    host: { kind: "staging", app: "mbia" },
    home: { path: "/", heading: MBIA_HOME },
    inner: { path: "/contact", heading: MBIA_CONTACT },
  },
  {
    name: "Signal",
    host: { kind: "staging", app: "signal" },
    home: { path: "/", heading: SIGNAL_HOME },
    inner: { path: "/about", heading: SIGNAL_ABOUT },
  },
];

/**
 * Analytics hosts the sites load (CSP in apps/web/barrels/vercel.json, PostHog
 * and Google Analytics in packages/ui). The production runs abort these so the
 * smoke never counts as a visitor.
 */
export const ANALYTICS =
  /(?:cloudflareinsights\.com|\/cdn-cgi\/rum|posthog\.com|googletagmanager\.com|google-analytics\.com|analytics\.google\.com|doubleclick\.net)/iu;

/** Chrome's console line for a request the smoke itself aborted. */
const ABORTED_LOAD = "Failed to load resource: net::ERR_FAILED";

/**
 * True for the console line Chrome logs when the smoke aborts an analytics
 * request. The smoke causes that line, so the page-health report drops it; any
 * other error, from an analytics host or anywhere else, still fails.
 */
export function isAbortedAnalyticsLoad(issue: {
  detail: string;
  kind: string;
  source: string;
}): boolean {
  return (
    issue.kind === "console-error" &&
    issue.detail === ABORTED_LOAD &&
    ANALYTICS.test(issue.source)
  );
}

/**
 * Console errors that are known third-party noise. Each entry needs a reason;
 * add none without one. `pattern` is tested against "<message> <source url>".
 */
export const CONSOLE_ERROR_ALLOWLIST: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /challenges\.cloudflare\.com\/cdn-cgi\/challenge-platform/u,
    reason:
      "Cloudflare Turnstile's own iframe logs its internal state through console.error (format strings such as '%c%d font-size:0') in headless Chrome; it is not an app error.",
  },
];
