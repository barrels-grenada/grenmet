import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  agreesOnIndexing,
  hiddenFiles,
  linksToHidden,
  pageAddress,
  withIndexing,
} from "./export-rules.mjs";

const headers = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);
const none = { careers: false, news: false, tenders: false };
const all = { careers: true, news: true, tenders: true };
const ORIGINS = ["https://preview.example.test", "https://gaa.example.test"];
const hiddenOn = (page, html, shown = none) =>
  linksToHidden(html, page, ORIGINS, shown);

test("every page says noindex until the launch setting is on", () => {
  assert.ok(
    withIndexing(headers, false).includes(
      "\n/*\n  X-Robots-Tag: noindex, nofollow\n"
    )
  );
  assert.equal(withIndexing(headers, true), headers);
});

test("a headers file without a block for every page stops the build", () => {
  assert.throws(() => withIndexing("/about\n  A: b\n", false));
});

test("sections, their documents and the sitemap are deleted unless on", () => {
  const files = hiddenFiles(none, false);
  for (const file of [
    "careers.html",
    "news.html",
    "news",
    "tenders.html",
    "documents",
    "sitemap.xml",
  ]) {
    assert.ok(files.includes(file), file);
  }
  assert.deepEqual(hiddenFiles(all, true), []);
  assert.ok(
    !hiddenFiles({ ...none, tenders: true }, true).includes("documents")
  );
});

test("the address of a page comes from its file", () => {
  assert.equal(pageAddress("index.html"), "/");
  assert.equal(pageAddress("projects/a.html"), "/projects/a");
});

test("a link to a hidden page is found however it is written", () => {
  for (const [page, link, found] of [
    ["/", "/tenders", "/tenders"],
    ["/", "/tenders#x", "/tenders"],
    ["/", "/tenders/?a=1&amp;b=2", "/tenders"],
    ["/", "/tenders.html", "/tenders"],
    ["/", "tenders", "/tenders"],
    ["/projects/a", "../careers", "/careers"],
    ["/projects/a", "/news/an-article", "/news/an-article"],
    ["/", "https://preview.example.test/news", "/news"],
    ["/", "http://gaa.example.test/news", "/news"],
    ["/", "//gaa.example.test/%74enders", "/tenders"],
    ["/", "/documents/a.pdf", "/documents/a.pdf"],
  ]) {
    const html = `<a class="x" href="${link}">A</a>`;
    assert.deepEqual(hiddenOn(page, html), [found], link);
    assert.deepEqual(hiddenOn(page, html, all), [], link);
  }
});

test("a link in the data of the phone menu is found too", () => {
  assert.deepEqual(hiddenOn("/", String.raw`[{\"href\":\"/careers\"}]`), [
    "/careers",
  ]);
});

test("other links are left alone", () => {
  for (const link of [
    "/careers-day",
    "careers",
    "https://other.example.test/tenders",
    "mailto:a@example.test",
    "http://[",
    "/%",
  ]) {
    assert.deepEqual(hiddenOn("/projects/a", `<a href="${link}">A</a>`), []);
  }
});

test("a page built with another launch setting is noticed", () => {
  const hidden = '<meta name="robots" content="noindex, nofollow"/>';
  assert.ok(agreesOnIndexing("index.html", hidden, false));
  assert.ok(!agreesOnIndexing("index.html", hidden, true));
  assert.ok(!agreesOnIndexing("index.html", "", false));
  assert.ok(agreesOnIndexing("404.html", hidden, true));
});
