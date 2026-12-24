/** A run of words in a line of a lesson. */
export interface TextRun {
  /** Set for a link: always an https address. */
  href?: string;
  kind: "bold" | "italic" | "link" | "plain";
  text: string;
}

interface TextList {
  items: TextRun[][];
  kind: "bullets" | "steps";
  /** The number typed at the first step, so that a list inside the steps does not start them again. */
  start?: number;
}

interface TextLine {
  kind: "heading" | "paragraph";
  runs: TextRun[];
}

export type TextBlock = TextLine | TextList;

const RUN =
  /\*\*([^*]+)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|(https:\/\/[^\s<>"]*[^\s<>".,;:!?)])/gu;
const HEADING = /^#{1,3}\s+(\S.*)$/u;
const BULLET = /^\s*[-*]\s+(\S.*)$/u;
const STEP = /^\s*(\d{1,3})[.)]\s+(\S.*)$/u;
const LINES = /\r\n|\r|\n/u;

export function textRuns(line: string): TextRun[] {
  const runs: TextRun[] = [];
  let from = 0;
  for (const match of line.matchAll(RUN)) {
    const [whole, bold, italic, href] = match;
    if (match.index > from) {
      runs.push({ kind: "plain", text: line.slice(from, match.index) });
    }
    if (bold) {
      runs.push({ kind: "bold", text: bold });
    } else if (italic) {
      runs.push({ kind: "italic", text: italic });
    } else {
      runs.push({ href, kind: "link", text: whole });
    }
    from = match.index + whole.length;
  }
  if (from < line.length) {
    runs.push({ kind: "plain", text: line.slice(from) });
  }
  return runs;
}

function listItem(
  line: string
): { kind: TextList["kind"]; start?: number; text: string } | undefined {
  const [, number, words] = STEP.exec(line) ?? [];
  if (number && words) {
    return { kind: "steps", start: Number(number), text: words };
  }
  const text = BULLET.exec(line)?.[1];
  return text ? { kind: "bullets", text } : undefined;
}

/**
 * The blocks of a lesson text. Only headings, lists, bold, italics and written-out
 * https addresses mean something; everything else, HTML included, stays the words
 * that were typed.
 */
export function lessonBlocks(body: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let paragraph: string[] = [];
  // An empty line between two steps does not start the numbers again.
  let list: TextList | undefined;
  let inItem = false;

  const closeParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", runs: textRuns(paragraph.join(" ")) });
      paragraph = [];
    }
  };

  for (const line of body.split(LINES)) {
    const item = listItem(line);
    const heading = HEADING.exec(line)?.[1];
    if (item) {
      closeParagraph();
      const { text, ...marks } = item;
      if (list?.kind !== item.kind) {
        list = { items: [], ...marks };
        blocks.push(list);
      }
      list.items.push(textRuns(text));
      inItem = true;
    } else if (heading) {
      closeParagraph();
      list = undefined;
      blocks.push({ kind: "heading", runs: textRuns(heading) });
    } else if (line.trim() && inItem && list) {
      // The rest of the item, typed on a line of its own.
      list.items.at(-1)?.push(...textRuns(` ${line.trim()}`));
    } else if (line.trim()) {
      list = undefined;
      paragraph.push(line.trim());
    } else {
      closeParagraph();
      inItem = false;
    }
  }
  closeParagraph();
  return blocks;
}
