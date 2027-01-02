import { createRequire } from "node:module";
import remarkGfm from "remark-gfm";

// Signal's ReactMarkdown uses this same Remark pipeline. Resolve the parser
// and converter from the existing Markdown tooling until they can be shared.
const local = createRequire(import.meta.url);
const dependencyOf = (from, name) => createRequire(from.resolve(name));
const gfm = dependencyOf(local, "remark-gfm");
const collections = dependencyOf(local, "@content-collections/mdx");
const bundler = dependencyOf(collections, "mdx-bundler");
const esbuild = dependencyOf(bundler, "@mdx-js/esbuild");
const mdx = dependencyOf(esbuild, "@mdx-js/mdx");
const markdown = gfm("unified")
  .unified()
  .use(gfm("remark-parse").default)
  .use(remarkGfm)
  .use(mdx("remark-rehype").default, { allowDangerousHtml: true });

const ALLOWED = /^(?:https?:\/\/|mailto:|\/(?![/\\]|%2f|%5c)|#)/iu;
const BASE = "https://base.invalid";
// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject URL characters the browser may silently strip or reinterpret.
const CONTROL = /[\\\u0000-\u0020\u007f]/u;

function linkAddress(href) {
  if (!ALLOWED.test(href) || CONTROL.test(href) || !URL.canParse(href, BASE))
    return;
  const { username, password } = new URL(href, BASE);
  return username || password ? undefined : href;
}

/** @typedef {string | { tag: string, props: Record<string, unknown>, children: MarkdownNode[] }} MarkdownNode */

/** @returns {MarkdownNode[]} */
function safeNode(node) {
  // As in ReactMarkdown, raw HTML is shown as escaped text, never as nodes.
  if (node.type === "text" || node.type === "raw") return [node.value];
  if (node.type !== "element" || node.tagName === "img") return [];
  const children = node.children.flatMap(safeNode);
  const { tagName: tag, properties } = node;
  if (tag === "a") {
    const href = linkAddress(properties.href ?? "");
    return href
      ? [{ tag, props: { href, title: properties.title }, children }]
      : children;
  }
  // These properties are made by the Markdown parser, never parsed from HTML.
  const { start, type, checked, disabled, className, align, id } = properties;
  return [
    {
      tag,
      props: {
        start,
        type,
        checked,
        disabled,
        className: className?.join(" "),
        align,
        id,
      },
      children,
    },
  ];
}

/** Text and element names only. The React renderer escapes every text node. */
export function readMarkdown(text) {
  return markdown.runSync(markdown.parse(text)).children.flatMap(safeNode);
}
