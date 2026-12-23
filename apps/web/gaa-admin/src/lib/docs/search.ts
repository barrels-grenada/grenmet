// Matching for the documentation search. Pure and free of page data, so the
// search box in the browser can import it.

import type { DocsSection } from "./sections";

export interface DocsSearchPage {
  href: string;
  sections: DocsSection[];
  title: string;
}

export interface DocsSearchResult {
  excerpt: string;
  heading: string;
  /** The page, at the matching section when there is one. */
  href: string;
  title: string;
}

const WHITESPACE = /\s+/u;
const EXCERPT_LEAD = 40;
const EXCERPT_LENGTH = 120;

function excerptOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const found = terms.map((term) => lower.indexOf(term)).filter((i) => i >= 0);
  const first = found.length > 0 ? Math.min(...found) : 0;
  const from =
    first > EXCERPT_LEAD ? text.indexOf(" ", first - EXCERPT_LEAD) + 1 : 0;
  const cut = text.slice(from, from + EXCERPT_LENGTH).trim();
  return `${from > 0 ? "…" : ""}${cut}${from + EXCERPT_LENGTH < text.length ? "…" : ""}`;
}

/**
 * Every word typed must appear in the page. A page is listed once, at its best
 * section: a title match ranks above a heading match, then the body text.
 */
export function searchDocs(
  pages: DocsSearchPage[],
  query: string,
  limit = 12
): DocsSearchResult[] {
  const terms = query.toLowerCase().split(WHITESPACE).filter(Boolean);
  if (terms.length === 0) {
    return [];
  }
  const count = (value: string) => {
    const lower = value.toLowerCase();
    return terms.filter((term) => lower.includes(term)).length;
  };
  const scored: { result: DocsSearchResult; score: number }[] = [];
  for (const page of pages) {
    const all = [
      page.title,
      ...page.sections.map((s) => `${s.heading} ${s.text}`),
    ].join(" ");
    if (count(all) < terms.length) {
      continue;
    }
    const sectionScore = (section: DocsSection) =>
      count(section.heading) * 10 + count(section.text);
    let best: DocsSection | undefined;
    for (const section of page.sections) {
      if (sectionScore(section) > (best ? sectionScore(best) : 0)) {
        best = section;
      }
    }
    scored.push({
      score: count(page.title) * 100 + (best ? sectionScore(best) : 0),
      result: {
        excerpt: excerptOf((best ?? page.sections[0])?.text ?? "", terms),
        heading: best?.heading ?? "",
        href: best?.id ? `${page.href}#${best.id}` : page.href,
        title: page.title,
      },
    });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.result);
}
