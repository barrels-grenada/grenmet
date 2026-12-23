import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseEnv } from "../src/env.ts";
import { hiddenFiles, linksToHidden, withIndexing } from "./export-rules.mjs";

const headers = readFileSync(
  new URL("../public/_headers", import.meta.url),
  "utf8"
);
const before = parseEnv({});
const after = parseEnv({
  GAA_LAUNCHED: "true",
  GAA_SHOW_CAREERS: "true",
  GAA_SHOW_TENDERS: "true",
});

test("every page says noindex until the launch setting is on", () => {
  assert.ok(
    withIndexing(headers, before.GAA_LAUNCHED).includes(
      "\n/*\n  X-Robots-Tag: noindex, nofollow\n"
    )
  );
  assert.equal(withIndexing(headers, after.GAA_LAUNCHED), headers);
});

test("a headers file without a block for every page stops the build", () => {
  assert.throws(() => withIndexing("/about\n  A: b\n", false));
});

test("careers, tenders and the sitemap are deleted unless switched on", () => {
  assert.deepEqual(hiddenFiles(before), [
    "careers.html",
    "careers.txt",
    "careers",
    "tenders.html",
    "tenders.txt",
    "tenders",
    "sitemap.xml",
  ]);
  assert.deepEqual(hiddenFiles(after), []);
});

test("a link to a hidden page is found, and no other link", () => {
  const html = '<a href="/tenders#x">A</a><a href="/careers-day">B</a>';
  assert.deepEqual(linksToHidden(html, before), ["/tenders"]);
  assert.deepEqual(linksToHidden(html, after), []);
});
