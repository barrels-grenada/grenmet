// The build-time snapshot follows Signal's CMS content pipeline. A configured
// CMS owns the entire news section, including a successfully emptied feed.
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CMS_SNAPSHOT } from "../src/lib/news.ts";
import { readCover } from "./cms-cover.mjs";

const TIMEOUT_MS = 20_000;
const LAST_PAGE = 99_999;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const text = z.string().trim().min(1);
const feed = z.object({
  items: z.array(
    z.object({
      slug: z.string().regex(SLUG),
      title: text,
      summary: text,
      content: z.string().refine((value) => value.trim().length > 0),
      publishedAt: z.iso.date().nullable(),
      cover: z.object({ url: text, alt: text, credit: text }).nullable(),
    })
  ),
  nextPage: z.number().int().min(1).max(LAST_PAGE).nullable(),
});

function fail(message) {
  throw new Error(`GAA news from the CMS: ${message}`);
}

function cmsOrigin(base) {
  if (!URL.canParse(base)) fail("the CMS address is not a web address");
  const { protocol, hostname, username, password, origin } = new URL(base);
  if (username || password) fail("the CMS address must not hold a sign-in");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  if (!(protocol === "https:" || (protocol === "http:" && local)))
    fail("the CMS address must use HTTPS");
  return origin;
}

async function get(address) {
  const response = await fetch(address, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    throw new Error("could not be read (connection, timeout or redirect)");
  });
  if (!response.ok) throw new Error(`answered HTTP ${response.status}`);
  return response;
}

async function readPage(origin, page) {
  const url = new URL(`/api/public/gaa-news?page=${page}`, origin);
  const body = await (await get(url)).json();
  const result = feed.safeParse(body);
  if (!result.success) {
    throw new Error(
      `invalid feed (${result.error.issues.map(({ path }) => path.join(".") || "root").join(", ")})`
    );
  }
  if (
    result.data.nextPage !== null &&
    (result.data.nextPage !== page + 1 || result.data.items.length === 0)
  )
    throw new Error("nextPage must advance a nonempty page or be null");
  return result.data;
}

async function list(origin) {
  const articles = new Map();
  for (let page = 1; page !== null; ) {
    const current = page;
    const result = await readPage(origin, current).catch((error) => {
      const reason =
        error instanceof SyntaxError ? "invalid JSON" : error.message;
      fail(
        `feed page ${current} ${reason}${reason === "answered HTTP 404" ? " (the CMS news switch is off or unavailable)" : ""}`
      );
    });
    for (const article of result.items) {
      if (articles.has(article.slug)) fail(`duplicate slug ${article.slug}`);
      articles.set(article.slug, article);
    }
    page = result.nextPage;
  }
  return [...articles.values()];
}

export async function writeCmsNews(root, settings) {
  const pictures = path.join(root, "public/cms-news");
  const snapshot = path.join(root, CMS_SNAPSHOT);
  await rm(pictures, { recursive: true, force: true });
  if (!(settings.GAA_SHOW_NEWS && settings.GAA_CMS_URL)) {
    await writeFile(snapshot, "null");
    return;
  }

  const origin = cmsOrigin(settings.GAA_CMS_URL);
  const items = await list(origin);
  const { readMarkdown } = await import("./cms-markdown.mjs");
  const stage = await mkdtemp(path.join(path.dirname(snapshot), "gaa-news-"));
  const articles = [];
  try {
    for (const { slug, content, cover, publishedAt, title, summary } of items) {
      const picture =
        cover &&
        (await readCover(origin, cover, get).catch((error) => {
          fail(`${slug}: cover ${error.message}`);
        }));
      if (picture)
        await writeFile(path.join(stage, picture.name), picture.bytes);
      articles.push({
        slug,
        title,
        summary,
        publishedAt: publishedAt ?? undefined,
        markdown: readMarkdown(content),
        cover: picture ? picture.cover : null,
      });
    }
    await rename(stage, pictures);
    await writeFile(snapshot, JSON.stringify(articles));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
