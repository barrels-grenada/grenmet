import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("finish-export.mjs", import.meta.url));
const NOINDEX = '<meta name="robots" content="noindex, nofollow"/>';
const LAST_STEP = /&& next build && node scripts\/finish-export\.mjs$/u;
const NO_SNAPSHOT = /GAA CMS news snapshot is missing/u;

/** A small finished build in a folder of its own, with the given files on top. */
function site(files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "gaa-export-"));
  const all = {
    "public/_headers": "# note\n/*\n  X-Frame-Options: DENY\n",
    ".content-collections/generated/index.js": "export const allNews = [];",
    "package.json": '{"type":"module"}',
    "out/index.html": NOINDEX,
    "out/careers.html": NOINDEX,
    "out/news/no-article.html": NOINDEX,
    "out/documents/a.pdf": "a document",
    "out/sitemap.xml": "<urlset/>",
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

/** Runs the last build step as the build does, without this shell's settings. */
function finish(root, settings = {}) {
  const { PATH } = process.env;
  const run = spawnSync(process.execPath, [script, root], {
    encoding: "utf8",
    env: { PATH, ...settings },
  });
  return { failed: run.status !== 0, message: run.stderr };
}

const has = (root, file) => existsSync(path.join(root, "out", file));
const headersOf = (root) =>
  readFileSync(path.join(root, "out/_headers"), "utf8");

test("the build ends with this step", () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
  );
  assert.match(scripts.build, LAST_STEP);
});

test("without settings nothing hidden is left and nothing may be listed", () => {
  const root = site();
  assert.deepEqual(finish(root), { failed: false, message: "" });
  for (const file of ["careers.html", "news", "documents", "sitemap.xml"]) {
    assert.ok(!has(root, file), file);
  }
  assert.ok(headersOf(root).includes("X-Robots-Tag: noindex"));
});

test("a launch in .env.production keeps the sitemap and drops noindex", () => {
  const root = site({
    ".env.production": "GAA_LAUNCHED=true\n",
    "out/index.html": "launched",
    "out/careers.html": "launched",
    "out/404.html": NOINDEX,
  });
  assert.deepEqual(finish(root), { failed: false, message: "" });
  assert.ok(has(root, "sitemap.xml"));
  assert.ok(!headersOf(root).includes("X-Robots-Tag"));
});

test("settings files count in the order of Next.js, a set variable first", () => {
  const files = {
    ".env": "GAA_SHOW_CAREERS=true\nSWITCH=true\nGAA_SHOW_TENDERS=$SWITCH\n",
    ".env.production": "GAA_SHOW_CAREERS=false\n",
  };
  const root = site(files);
  assert.equal(finish(root).failed, false);
  assert.ok(!has(root, "careers.html"));
  assert.ok(has(root, "documents/a.pdf"));
  const set = site(files);
  assert.equal(finish(set, { GAA_SHOW_CAREERS: "true" }).failed, false);
  assert.ok(has(set, "careers.html"));
});

test("news stays hidden while there is no article", () => {
  const empty = site();
  assert.equal(finish(empty, { GAA_SHOW_NEWS: "true" }).failed, false);
  assert.ok(!has(empty, "news"));
  const one = site({
    ".content-collections/generated/index.js": "export const allNews = [{}];",
  });
  assert.equal(finish(one, { GAA_SHOW_NEWS: "true" }).failed, false);
  assert.ok(has(one, "news"));
});

test("the CMS snapshot supplies the article count when news reads the feed", () => {
  const settings = {
    GAA_SHOW_NEWS: "true",
    GAA_CMS_URL: "http://127.0.0.1:9123",
  };
  const file = ".content-collections/gaa-news-markdown.json";
  const cms = site({ [file]: '[{"slug":"example"}]' });
  assert.equal(finish(cms, settings).failed, false);
  assert.ok(has(cms, "news"));
  const empty = site({
    [file]: "[]",
    ".content-collections/generated/index.js": "export const allNews = [{}];",
  });
  assert.equal(finish(empty, settings).failed, false);
  assert.ok(!has(empty, "news"));
  const failed = site({ [file]: "null" });
  assert.match(finish(failed, settings).message, NO_SNAPSHOT);
});

test("a page that links to a hidden one stops the build", () => {
  const run = finish(
    site({ "out/projects/a.html": `${NOINDEX}<a href="../careers">A</a>` })
  );
  assert.ok(run.failed);
  assert.ok(run.message.includes("projects/a.html links to /careers"));
});

test("pages and headers with another launch setting stop the build", () => {
  for (const run of [
    finish(site(), { GAA_LAUNCHED: "true" }),
    finish(site({ "out/index.html": "launched" })),
  ]) {
    assert.ok(run.failed);
    assert.ok(run.message.includes("another GAA_LAUNCHED"));
  }
});

test("only a test copy links to the staging copy of the airport website", () => {
  const page = `${NOINDEX}<a href="https://mbia.barrels.gd/contact">Contact</a>`;
  const files = {
    "out/index.html": page,
    "out/a.js": '"https://mbia.barrels.gd"',
  };
  const read = (root, file) =>
    readFileSync(path.join(root, "out", file), "utf8");
  for (const branch of ["staging", "dev"]) {
    const root = site(files);
    assert.equal(finish(root, { CF_PAGES_BRANCH: branch }).failed, false);
    assert.equal(
      read(root, "index.html"),
      page.replace("mbia.barrels.gd", "mbia.staging.barrels.gd")
    );
    assert.equal(read(root, "a.js"), '"https://mbia.staging.barrels.gd"');
  }
  for (const branch of ["main", ""]) {
    const root = site(files);
    assert.equal(finish(root, { CF_PAGES_BRANCH: branch }).failed, false);
    assert.equal(read(root, "index.html"), page);
  }
});
