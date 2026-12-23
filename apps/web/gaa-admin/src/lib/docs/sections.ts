// Cuts a documentation page's MDX source into its h2 sections, as plain text.
// Used at build time (content-collections.ts) for search and "On this page".
// No imports: the build config loads it too.

export interface DocsSection {
  /** The h2 heading, empty for the text before the first one. */
  heading: string;
  /** The id of the h2 on the rendered page, empty for the introduction. */
  id: string;
  text: string;
}

const CODE_OR_H1 = /^(?:# |import |export )/u;
const NON_WORD = /[^a-z0-9]+/gu;
const EDGE_DASH = /^-+|-+$/gu;

export function slugify(text: string): string {
  return text.toLowerCase().replace(NON_WORD, "-").replace(EDGE_DASH, "");
}

const MARKUP: [RegExp, string][] = [
  [/\{\{[^}]*\}\}/gu, " "], // MDX annotations
  [/<\/?(?:[A-Za-z][^>]*)?>/gu, " "], // JSX tags and fragments
  [/!?\[([^\]]*)\]\([^)]*\)/gu, "$1"], // links and images keep their words
  [/^\s*(?:[-*+]|\d+\.)\s+/u, ""], // list markers
  [/^\s*(?:#{1,6}|>)\s*/u, ""], // heading and quote markers
  [/^[\s|:-]+$/u, " "], // table rules
  [/[*`_|]+/gu, " "], // emphasis, code and table cells
  [/\s+/gu, " "],
];

function plain(line: string): string {
  let text = line;
  for (const [pattern, replacement] of MARKUP) {
    text = text.replace(pattern, replacement);
  }
  return text.trim();
}

export function docsSections(source: string): DocsSection[] {
  const seen = new Map<string, number>();
  const sections: DocsSection[] = [{ heading: "", id: "", text: "" }];
  for (const line of source.split("\n")) {
    // The h1 repeats the page title; import and export lines are code.
    if (CODE_OR_H1.test(line)) {
      continue;
    }
    if (line.startsWith("## ")) {
      const heading = plain(line);
      const base = slugify(heading);
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      sections.push({
        heading,
        id: count === 1 ? base : `${base}-${count}`,
        text: "",
      });
      continue;
    }
    const text = plain(line);
    const current = sections.at(-1);
    if (text && current) {
      current.text = current.text ? `${current.text} ${text}` : text;
    }
  }
  return sections.filter((section) => section.heading || section.text);
}
