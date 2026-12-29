/** The parts of a compiled page this file reads: elements with a tag and children. */
interface HtmlNode {
  children?: HtmlNode[];
  tagName?: string;
}

const HEADING = /^h([1-6])$/u;
/** The page title is the h1, so the text below it starts here. */
const TOP_LEVEL = 2;

function headingsIn(node: HtmlNode): HtmlNode[] {
  return (node.children ?? []).flatMap((child) =>
    HEADING.test(child.tagName ?? "") ? [child] : headingsIn(child)
  );
}

/**
 * Moves the headings of a page up so they start at h2 and never skip a level.
 * Many pages from the old site start at h3 or h4, which leaves a hole in the
 * list of headings that screen reader users move through.
 */
export function rehypeHeadingLevels() {
  return (tree: HtmlNode) => {
    const headings = headingsIn(tree).map((node) => ({
      level: Number(HEADING.exec(node.tagName ?? "")?.[1]),
      node,
    }));
    const lift = Math.min(...headings.map(({ level }) => level)) - TOP_LEVEL;
    let previous = TOP_LEVEL - 1;
    for (const { level, node } of headings) {
      previous = Math.min(level - lift, previous + 1);
      node.tagName = `h${previous}`;
    }
  };
}
