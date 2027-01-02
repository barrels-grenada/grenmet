import { carriesSignIn } from "./web-address";

interface LexicalNode {
  children?: LexicalNode[];
  fields?: { url?: string };
  /** A sum: 1 bold, 2 italic, then marks the site does not show. */
  format?: number | string;
  listType?: string;
  tag?: string;
  text?: string;
  type?: string;
}

const HEADING_TAG = /^h[1-6]$/u;
/** Characters Markdown reads as markup anywhere in a line. */
const MARKUP = /[\\`*_[\]<>!]/gu;
/** Marks that only mean something where a line starts: headings and lists. */
const LINE_START = /^(\s*)(#{1,6}(?=\s)|[-+](?=\s))/u;
const NUMBERED_START = /^(\s*\d+)([.)])(?=\s)/u;
const SAFE_URL = /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\])|#)[^\s()<>]*$/iu;

const nodesOf = (node: LexicalNode) =>
  Array.isArray(node.children) ? node.children : [];

function lexicalText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const value = node as LexicalNode;
  if (typeof value.text === "string") return value.text;
  const content = nodesOf(value).map(lexicalText).join("");
  return ["heading", "listitem", "paragraph", "quote"].includes(
    value.type ?? ""
  )
    ? `${content}\n\n`
    : content;
}

/** Rich text as plain paragraphs for the public feed. */
export function bodyToText(body: unknown): string {
  if (typeof body === "string") return body;
  if (!body || typeof body !== "object") return "";
  return lexicalText((body as { root?: unknown }).root).trim();
}

/** Marks sit against the letters, or Markdown shows them instead of using them. */
function marked(text: string, format: number): string {
  const inner = text.trim();
  if (!inner) return text;
  const bold = format % 2 === 1;
  const italic = Math.floor(format / 2) % 2 === 1;
  const mark = `${bold ? "**" : ""}${italic ? "_" : ""}`;
  const start = text.length - text.trimStart().length;
  return `${text.slice(0, start)}${mark}${inner}${[...mark].reverse().join("")}${text.slice(start + inner.length)}`;
}

function inline(node: LexicalNode): string {
  if (typeof node.text === "string") {
    const text = node.text.replace(MARKUP, "\\$&");
    return marked(text, typeof node.format === "number" ? node.format : 0);
  }
  if (node.type === "linebreak") return "  \n";
  const content = nodesOf(node).map(inline).join("");
  // A bracket would end the link early, so it travels in its coded form.
  const url = node.fields?.url?.replaceAll("(", "%28").replaceAll(")", "%29");
  // What the page will read: a backslash would escape the character after it.
  const read = url?.replaceAll("\\", "%5C");
  return (node.type === "link" || node.type === "autolink") &&
    url &&
    SAFE_URL.test(url) &&
    read &&
    !carriesSignIn(read)
    ? // Markdown decodes character codes, so "&" is written as one itself.
      `[${content}](${read.replaceAll("&", "&amp;")})`
    : content;
}

const lineOf = (node: LexicalNode) =>
  nodesOf(node)
    .map(inline)
    .join("")
    .trim()
    .replace(LINE_START, "$1\\$2")
    .replace(NUMBERED_START, "$1\\$2");

function listLines(list: LexicalNode, depth: number): string[] {
  let position = 0;
  return nodesOf(list).flatMap((item) => {
    const nested = nodesOf(item).filter((child) => child.type === "list");
    const own = nodesOf(item).filter((child) => child.type !== "list");
    const deeper = nested.flatMap((child) => listLines(child, depth + 1));
    if (own.length === 0) return deeper;
    position += 1;
    const mark = list.listType === "number" ? `${position}.` : "-";
    return [
      `${"   ".repeat(depth)}${mark} ${lineOf({ children: own })}`,
      ...deeper,
    ];
  });
}

function blockOf(node: LexicalNode): string {
  if (node.type === "list") return listLines(node, 0).join("\n");
  const line = lineOf(node);
  if (!line) return "";
  if (node.type === "quote") return `> ${line}`;
  if (node.type !== "heading") return line;
  // The page's own title is the only h1.
  const level = HEADING_TAG.test(node.tag ?? "") ? Number(node.tag?.[1]) : 2;
  return `${"#".repeat(Math.max(2, level))} ${line}`;
}

/**
 * Rich text as Markdown, so the subheadings, lists, links and emphasis an editor
 * sets reach the article page. Text an editor types is escaped: it is never read
 * as markup.
 */
export function bodyToMarkdown(body: unknown): string {
  if (typeof body === "string") return body;
  if (!body || typeof body !== "object") return "";
  const root = (body as { root?: LexicalNode }).root;
  return root ? nodesOf(root).map(blockOf).filter(Boolean).join("\n\n") : "";
}
