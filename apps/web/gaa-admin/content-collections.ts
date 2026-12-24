import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineCollection, defineConfig } from "@content-collections/core";
import type { Options as MdxOptions } from "@content-collections/mdx";
import { compileMDX } from "@content-collections/mdx";
import { mdxAnnotations } from "mdx-annotations";
import remarkGfm from "remark-gfm";
import { z } from "zod";
import { docsSections, slugify } from "./src/lib/docs/sections";

// The staff documentation (#2908) is compiled at build time. Each page is then
// written out as a plain ES module (writeDocsModules), so the app evaluates no
// string at runtime: a Cloudflare Worker forbids eval and `new Function`.

interface HastNode {
  children?: HastNode[];
  properties?: Record<string, unknown>;
  tagName?: string;
  type: string;
  value?: string;
}

// @content-collections/mdx v0.2 Options does not expose recmaPlugins: extend it locally.
interface ExtendedMdxOptions extends MdxOptions {
  recmaPlugins?: NonNullable<MdxOptions["remarkPlugins"]>;
}

function textOf(node: HastNode): string {
  if (node.type === "text") {
    return node.value ?? "";
  }
  return (node.children ?? []).map(textOf).join("");
}

/** Gives every h2 an id so a section can be linked, with -2, -3 for repeats. */
function rehypeH2Ids() {
  return (tree: HastNode) => {
    const seen = new Map<string, number>();
    const walk = (node: HastNode) => {
      if (node.type === "element" && node.tagName === "h2") {
        const base = slugify(textOf(node));
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        node.properties = {
          ...node.properties,
          id: count === 1 ? base : `${base}-${count}`,
        };
      }
      for (const child of node.children ?? []) {
        walk(child);
      }
    };
    walk(tree);
  };
}

const MODULES_DIR = ".content-collections/docs-modules";

interface CompiledDoc {
  _meta: { path: string };
  body: string;
  content: string;
  description: string;
  title: string;
}

/**
 * The compiled MDX is the body of a function that takes the React scope and
 * returns the page component. Writing it inside a real function declaration
 * gives the same code without `new Function`:
 *   modules/page-N.js  export default function load(React, ReactDOM, _jsx_runtime)
 *   modules/index.js   static imports, so the bundler sees every page
 *   modules/manifest.json  titles only, so the page text is not bundled twice
 *   modules/search.json  plain text by section, for search (server only)
 */
async function writeDocsModules(documents: CompiledDoc[]) {
  const pages = documents
    .map((doc) => ({ ...doc, path: doc._meta.path.replaceAll("\\", "/") }))
    .sort((a, b) => a.path.localeCompare(b.path));
  await rm(MODULES_DIR, { force: true, recursive: true });
  await mkdir(MODULES_DIR, { recursive: true });
  await Promise.all(
    pages.map((page, index) =>
      writeFile(
        path.join(MODULES_DIR, `page-${index}.js`),
        `export default function load(React, ReactDOM, _jsx_runtime) {\n${page.body}\n}\n`
      )
    )
  );
  const imports = pages
    .map((_, index) => `import page${index} from "./page-${index}.js";`)
    .join("\n");
  const entries = pages
    .map((page, index) => `  ${JSON.stringify(page.path)}: page${index},`)
    .join("\n");
  await writeFile(
    path.join(MODULES_DIR, "index.js"),
    `${imports}\nexport const docsLoaders = {\n${entries}\n};\n`
  );
  await writeFile(
    path.join(MODULES_DIR, "index.d.ts"),
    `import type { ComponentType } from "react";
export type DocsLoader = (
  react: unknown,
  reactDom: unknown,
  jsxRuntime: unknown
) => { default: ComponentType<{ components?: Record<string, unknown> }> };
export const docsLoaders: Record<string, DocsLoader>;
`
  );
  await writeFile(
    path.join(MODULES_DIR, "manifest.json"),
    JSON.stringify(
      pages.map(({ path: pagePath, title, description }) => ({
        path: pagePath,
        title,
        description,
      }))
    )
  );
  await writeFile(
    path.join(MODULES_DIR, "search.json"),
    JSON.stringify(
      pages.map(({ path: pagePath, title, content }) => ({
        path: pagePath,
        title,
        sections: docsSections(content),
      }))
    )
  );
}

const docs = defineCollection({
  name: "staffdocs",
  directory: "src/content/docs",
  include: "**/*.mdx",
  schema: z.object({
    content: z.string(),
    title: z.string(),
    description: z.string().optional().default(""),
  }),
  transform: async (page, context) => {
    const mdxOptions: ExtendedMdxOptions = {
      remarkPlugins: [remarkGfm, mdxAnnotations.remark],
      rehypePlugins: [mdxAnnotations.rehype, rehypeH2Ids],
      recmaPlugins: [mdxAnnotations.recma],
    };
    const body = await compileMDX(context, page, mdxOptions);
    return { ...page, body };
  },
  onSuccess: (documents) => writeDocsModules(documents),
});

export default defineConfig({ content: [docs] });
