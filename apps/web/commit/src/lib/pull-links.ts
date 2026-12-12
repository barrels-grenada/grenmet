// Remark plugin run by Content Collections at build time: `#1234` in post
// text becomes a link to that pull request on GitHub. Code, existing links,
// and things like `a#12` or `/#12` are left alone.
// Imported by `content-collections.ts`, so keep it free of `@/` aliases.

import { pullRequestUrl } from "./github";

export interface MdastNode {
  children?: MdastNode[];
  type: string;
  url?: string;
  value?: string;
}

// A pull request reference is `#` and 3 to 6 digits, not all the same digit
// (`#000` and `#111` read as colours). Shorter or longer runs stay text.
export const PULL_REFERENCE =
  /(?<![\w&#/])#(?!(\d)\1*(?!\d))(\d{3,6})(?![\w-])/gu;
const SKIPPED = new Set(["code", "inlineCode", "link", "linkReference"]);

function split(value: string): MdastNode[] | undefined {
  const out: MdastNode[] = [];
  let last = 0;
  for (const match of value.matchAll(PULL_REFERENCE)) {
    const start = match.index;
    if (start > last) {
      out.push({ type: "text", value: value.slice(last, start) });
    }
    out.push({
      type: "link",
      url: pullRequestUrl(match[2] as string),
      children: [{ type: "text", value: match[0] }],
    });
    last = start + match[0].length;
  }
  if (out.length === 0) {
    return;
  }
  if (last < value.length) {
    out.push({ type: "text", value: value.slice(last) });
  }
  return out;
}

export function remarkPullLinks() {
  return (tree: MdastNode): void => {
    const visit = (node: MdastNode): void => {
      if (SKIPPED.has(node.type) || !node.children) {
        return;
      }
      node.children = node.children.flatMap((child) => {
        if (child.type === "text" && child.value !== undefined) {
          return split(child.value) ?? [child];
        }
        visit(child);
        return [child];
      });
    };
    visit(tree);
  };
}
