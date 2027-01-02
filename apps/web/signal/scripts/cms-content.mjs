// Brings Signal's published stories and briefs from the CMS into the build.
// With SIGNAL_CMS_URL unset the site is built from the files in content/. Set, the
// CMS is the only source, and anything it cannot give in full fails the build, so
// the site already published stays up. Run by content-collections.ts.

import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const TIMEOUT_MS = 20_000;
// A stop for a feed that never says it has ended.
const MAX_PAGES = 100;
const PICTURE = /\.(?:avif|gif|jpe?g|png|webp)$/iu;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const WEB_ADDRESS = /^https?:\/\//u;

/** Only web addresses become links. */
const webAddress = (value) => {
  if (!(WEB_ADDRESS.test(value ?? "") && URL.canParse(value))) return;
  const { username, password } = new URL(value);
  // A link with a sign-in written in it is never shown to readers.
  return username || password ? undefined : String(value);
};

const fail = (message) => {
  throw new Error(`Signal content from the CMS: ${message}`);
};

const text = (item, key) => {
  const value = item?.[key];
  if (typeof value !== "string" || !value.trim())
    fail(`${item?.slug ?? "an item"} has no ${key}`);
  return value;
};

/** The calendar day in Grenada (UTC-4, no summer time). */
const grenadaDay = (time) =>
  new Date(Date.parse(time) - 4 * 3_600_000).toISOString().slice(0, 10);

async function get(fetchImpl, url) {
  // A redirect is a sign-in page or a wrong address, never the content.
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) fail(`${url} answered ${response.status}`);
  return response;
}

async function list(fetchImpl, base, kind) {
  const items = [];
  let page = 1;
  while (page) {
    if (page > MAX_PAGES) fail(`the ${kind} feed does not end`);
    const url = new URL(`/api/public/signal?kind=${kind}&page=${page}`, base);
    const body = await (await get(fetchImpl, url)).json();
    if (!Array.isArray(body?.items)) fail(`the ${kind} feed has no items`);
    items.push(...body.items);
    // Anything else would loop, or publish part of the list as if it were all.
    if (body.nextPage !== null && body.nextPage !== page + 1)
      fail(`the ${kind} feed does not say which page is next`);
    page = body.nextPage;
  }
  return items;
}

/** A copy in the site itself, so that readers never depend on the CMS. */
async function savePicture(fetchImpl, base, directory, { slug, picture }) {
  if (!picture) return;
  // The error would repeat what it was given, and the log is kept.
  // So the story is named, never the address.
  const refused = (why) => fail(`${slug ?? "an item"}: its picture ${why}`);
  if (!URL.canParse(picture.url, base)) refused("address is unreadable");
  const url = new URL(picture.url, base);
  const extension = PICTURE.exec(url.pathname)?.[0].toLowerCase();
  if (url.username || url.password) refused("address holds a sign-in");
  if (url.origin !== new URL(base).origin || !extension)
    refused("is not a picture on the CMS");
  const name = `${createHash("sha256").update(url.href).digest("hex").slice(0, 16)}${extension}`;
  const response = await get(fetchImpl, url);
  await writeFile(
    path.join(directory, name),
    Buffer.from(await response.arrayBuffer())
  );
  return {
    src: `/cms/${name}`,
    alt: String(picture.alt ?? ""),
    caption: picture.caption ? String(picture.caption) : null,
    credit: picture.credit ? String(picture.credit) : null,
    source: webAddress(picture.sourceUrl),
    license: webAddress(picture.licence?.url)
      ? {
          label: String(picture.licence.label),
          url: picture.licence.url,
        }
      : undefined,
  };
}

function toStory(item, sections) {
  // The address, not the section field, says where the page is.
  const [section, slug, ...rest] = text(item, "slug").split("/");
  if (!(sections.includes(section) && NAME.test(slug ?? "")) || rest.length)
    fail(`${item.slug} is not a section and a name`);
  return {
    section,
    slug,
    title: text(item, "title"),
    dek: text(item, "dek"),
    author: text(item, "byline"),
    publishedAt: grenadaDay(item.publishedAt ?? item.updatedAt),
    reviewStatus: "published",
    draft: false,
    tags: (item.tags ?? []).map(String),
    // Only web addresses become links.
    sources: (item.sources ?? [])
      .filter((source) => webAddress(source?.url))
      .map(({ label, url }) => ({ label: String(label), url })),
    body: "",
    markdown: text(item, "bodyMarkdown"),
  };
}

function toBrief(item) {
  const date = text(item, "date");
  if (!DAY.test(date)) fail(`${item.slug} has no day`);
  return {
    date,
    title: text(item, "title"),
    dek: text(item, "dek"),
    presenter: text(item, "presenter"),
    reviewStatus: "published",
    body: "",
    markdown: text(item, "bodyMarkdown"),
  };
}

/** https only, so nothing on the way can change the news; http for this machine. */
function checkAddress(base) {
  // The address is not repeated in any message: the build log is kept, and a
  // mistyped address may hold a password.
  if (!URL.canParse(base)) fail("the CMS address is not a web address");
  const { protocol, hostname, username, password } = new URL(base);
  if (username || password) fail("the CMS address must not hold a sign-in");
  const local = ["localhost", "127.0.0.1"].includes(hostname);
  if (!(protocol === "https:" || (protocol === "http:" && local)))
    fail("the CMS address is not an https address");
}

/** The feed is newest first: keeps its order and the first of an address or day. */
const unique = (items, key) => {
  const seen = new Set();
  return items.filter((item) => {
    const name = key(item);
    const first = !seen.has(name);
    seen.add(name);
    return first;
  });
};

/**
 * Writes src/generated/cms.json, and the pictures to public/cms, for src/lib/content.ts.
 */
export async function writeCmsContent({
  root,
  sections,
  base = process.env.SIGNAL_CMS_URL,
  fetchImpl = fetch,
}) {
  const pictures = path.join(root, "public", "cms");
  const file = path.join(root, "src", "generated", "cms.json");
  await rm(pictures, { recursive: true, force: true });
  await mkdir(path.dirname(file), { recursive: true });
  const content = { source: "files", stories: [], briefs: [] };
  if (base) {
    checkAddress(base);
    // Only the origin is used, so nothing else in the setting can reach a message.
    const { origin } = new URL(base);
    await mkdir(pictures, { recursive: true });
    const stories = [];
    for (const item of await list(fetchImpl, origin, "stories")) {
      const picture = await savePicture(fetchImpl, origin, pictures, item);
      // null, not left out: no file picture may stand in for one taken down.
      stories.push({ ...toStory(item, sections), picture: picture ?? null });
    }
    const briefs = (await list(fetchImpl, origin, "briefs")).map(toBrief);
    // One list may be emptied by taking its last item down. Both empty is far
    // likelier the wrong CMS, or one nothing has been published to yet.
    if (stories.length + briefs.length === 0) fail("both feeds are empty");
    content.source = "cms";
    content.stories = unique(stories, (s) => `${s.section}/${s.slug}`);
    content.briefs = unique(briefs, (brief) => brief.date);
  }
  await writeFile(file, JSON.stringify(content));
  return content;
}
