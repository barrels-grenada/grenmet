import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSiteServer, resolveFile } from "./serve-out.mjs";

function site() {
  const root = path.join(mkdtempSync(path.join(tmpdir(), "gaa-out-")), "out");
  mkdirSync(path.join(root, "news"), { recursive: true });
  writeFileSync(path.join(root, "../outside.txt"), "outside");
  writeFileSync(path.join(root, "index.html"), "home");
  writeFileSync(path.join(root, "news.html"), "news");
  writeFileSync(path.join(root, "404.html"), "missing");
  writeFileSync(
    path.join(root, "_headers"),
    "# note\n/*\n  X-Robots-Tag: noindex\n"
  );
  return root;
}

test("finds a page by its address, also beside a folder of the same name", () => {
  const root = site();
  assert.equal(resolveFile(root, "/"), path.join(root, "index.html"));
  assert.equal(resolveFile(root, "/news?a=1"), path.join(root, "news.html"));
  assert.equal(resolveFile(root, "/news/"), path.join(root, "news.html"));
});

test("never leaves the folder and survives a broken address", () => {
  const root = site();
  assert.equal(resolveFile(root, "/..%2foutside.txt"), null);
  assert.equal(resolveFile(root, "/%"), null);
});

test("answers with the headers, and 404 for a page that is not there", async () => {
  const server = createSiteServer(site()).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(origin);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get("x-robots-tag"), "noindex");
    const missing = await fetch(`${origin}/tenders`);
    assert.equal(missing.status, 404);
    assert.equal(await missing.text(), "missing");
    // Names that no file can have must not end the server.
    for (const name of ["%00", "news%00.html", "a".repeat(5000)]) {
      const odd = await fetch(`${origin}/${name}`);
      assert.equal(odd.status, 404);
    }
    assert.equal((await fetch(`${origin}/news`)).status, 200);
  } finally {
    server.close();
  }
});
