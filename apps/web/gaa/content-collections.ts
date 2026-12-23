import type { Context } from "@content-collections/core";
import { defineCollection, defineConfig } from "@content-collections/core";
import { compileMDX } from "@content-collections/mdx";
import remarkGfm from "remark-gfm";
import {
  airportFrontMatter,
  newsFrontMatter,
  noticeFrontMatter,
  pageFrontMatter,
  projectFrontMatter,
} from "./src/lib/content-schema";

type MdxDocument = Parameters<typeof compileMDX>[1];

/** Adds the compiled text and the file name, which is the page's address: never rename a published file. */
async function withBody<T extends MdxDocument>(doc: T, context: Context) {
  const body = await compileMDX(context, doc, { remarkPlugins: [remarkGfm] });
  return { ...doc, body, slug: doc._meta.path };
}

const pages = defineCollection({
  name: "pages",
  directory: "content/pages",
  include: "*.mdx",
  schema: pageFrontMatter,
  transform: withBody,
});

const airports = defineCollection({
  name: "airports",
  directory: "content/airports",
  include: "*.mdx",
  schema: airportFrontMatter,
  transform: withBody,
});

const projects = defineCollection({
  name: "projects",
  directory: "content/projects",
  include: "*.mdx",
  schema: projectFrontMatter,
  transform: withBody,
});

const news = defineCollection({
  name: "news",
  directory: "content/news",
  include: "*.mdx",
  schema: newsFrontMatter,
  transform: withBody,
});

const notices = defineCollection({
  name: "notices",
  directory: "content/notices",
  include: "*.mdx",
  schema: noticeFrontMatter,
  transform: withBody,
});

export default defineConfig({
  content: [pages, airports, projects, news, notices],
});
