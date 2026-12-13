import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// The GAA and GMS documents moved to gms.barrels.gd/docs (#2908). Every page the
// portal serves needs a 301 from its old path on this host, and nothing else.
const PORTAL_CONTENT = new URL(
  "../../gaa-admin/src/content/docs/",
  import.meta.url
);
const DOCS_CONTENT = new URL("../src/content/", import.meta.url);
const MDX_EXTENSION = /\.mdx$/u;
const REDIRECTS = new URL("../public/_redirects", import.meta.url);

function mdxSlugs(dir) {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".mdx"))
    .map((file) => file.replaceAll("\\", "/").replace(MDX_EXTENSION, ""))
    .sort();
}

function redirectLines() {
  return readFileSync(REDIRECTS, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"));
}

test("_redirects sends every old GMS page path to the same path under gms.barrels.gd/docs", () => {
  const expected = mdxSlugs(PORTAL_CONTENT)
    .filter((slug) => slug !== "index")
    .map((slug) => `/${slug} https://gms.barrels.gd/docs/${slug} 301`)
    .sort();
  assert.ok(expected.length > 30);
  assert.deepEqual(redirectLines().sort(), expected);
});

test("the home page is not redirected", () => {
  for (const line of redirectLines()) {
    assert.ok(!line.startsWith("/ "), line);
  }
});

test("no GAA or GMS content is left in the docs app", () => {
  assert.deepEqual(mdxSlugs(DOCS_CONTENT), ["index"]);
});
