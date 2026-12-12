import type { Route } from "next";
import manifest from "../../../.content-collections/docs-modules/manifest.json";

// The staff documentation (#2908): MDX in src/content/docs, compiled at build
// time by content-collections (content-collections.ts), which also writes one
// plain module per page. Nothing is compiled or evaluated from a string at
// runtime, so it runs on a Cloudflare Worker. Owner: GAA/GMS.

export const DOCS_BASE = "/docs";

export interface DocsPage {
  description: string;
  /** Path under /docs, "index" for the landing page. */
  path: string;
  title: string;
}

export const docsPages: DocsPage[] = manifest;

/** The page for a catch-all slug (`undefined` is the landing page). */
export function findDocsPage(slug?: string[]): DocsPage | undefined {
  const path = slug && slug.length > 0 ? slug.join("/") : "index";
  return docsPages.find((page) => page.path === path);
}

/** The URL of a page in the portal. */
export function docsPageHref(path: string): Route {
  return (path === "index" ? DOCS_BASE : `${DOCS_BASE}/${path}`) as Route;
}

/**
 * The content was written for a host root ("/quickstart"); inside the portal
 * every internal link lives under /docs. External and anchor links are kept.
 */
export function docsHref(href: string): string {
  if (!href.startsWith("/") || href.startsWith("//")) {
    return href;
  }
  if (href === DOCS_BASE || href.startsWith(`${DOCS_BASE}/`)) {
    return href;
  }
  return href === "/" ? DOCS_BASE : `${DOCS_BASE}${href}`;
}
