import "server-only";

import searchPages from "../../../.content-collections/docs-modules/search.json";
import { docsPageHref } from "./pages";
import type { DocsSearchPage } from "./search";
import type { DocsSection } from "./sections";

// The staff documentation's text, written at build time. Server only: it
// reaches the browser through the signed-in documentation layout.

export function docsSearchIndex(): DocsSearchPage[] {
  return searchPages.map((page) => ({
    href: docsPageHref(page.path),
    sections: page.sections,
    title: page.title,
  }));
}

/** The h2 sections of one page, for "On this page". */
export function docsHeadings(path: string): DocsSection[] {
  const page = searchPages.find((entry) => entry.path === path);
  return page?.sections.filter((section) => section.id) ?? [];
}
