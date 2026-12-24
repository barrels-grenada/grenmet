const NOT_WORD = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-|-$/gu;
const SECTION_HEADING = /^## (.+)$/gmu;

/** "Mission & vision" becomes "mission-vision", for use after "#" in a link. */
export function slugify(text: string): string {
  return text.toLowerCase().replace(NOT_WORD, "-").replace(EDGE_DASHES, "");
}

/** The `##` headings of an MDX page, for the "On this page" list. */
export function sectionHeadings(
  markdown: string
): { readonly id: string; readonly text: string }[] {
  return [...markdown.matchAll(SECTION_HEADING)].map(([, heading = ""]) => {
    const text = heading.trim();
    return { id: slugify(text), text };
  });
}
