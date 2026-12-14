import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../apps/web/docs/", import.meta.url));
const fictionalApi = /Protocol API|api\.protocol\.chat|@example\/protocol/iu;
const read = (path) => readFileSync(`${root}${path}`, "utf8");
const files = readdirSync(`${root}src/content`, { recursive: true }).filter(
  (file) => file.endsWith(".mdx")
);
const routes = new Set(
  files.map((file) => (file === "index.mdx" ? "/" : `/${file.slice(0, -4)}`))
);

test("every docs navigation destination has content", () => {
  const navigation = read("src/components/Navigation.tsx");
  for (const match of navigation.matchAll(/href: "([^"]+)"/gu)) {
    assert.ok(routes.has(match[1]), `Missing content for ${match[1]}`);
  }
});

test("the homepage is Barrels-only and points GMS readers to the portal (#2908)", () => {
  const home = read("src/content/index.mdx");
  const links = [...home.matchAll(/\]\((https:\/\/[^)\s]+)\)/gu)].map(
    (m) => new URL(m[1])
  );
  assert.ok(
    links.some(
      (url) => url.host === "gms.barrels.gd" && url.pathname === "/docs"
    )
  );
  assert.deepEqual([...routes], ["/"]);
  for (const file of [
    "src/components/Header.tsx",
    "src/components/Footer.tsx",
  ]) {
    for (const match of read(file).matchAll(/href[:=]\s*"(\/[^"#]*)"/gu)) {
      assert.ok(routes.has(match[1]), `${file}: unresolved ${match[1]}`);
    }
  }
});

test("docs contain no fictional API instructions or broken local page links", () => {
  for (const file of files) {
    const content = read(`src/content/${file}`);
    assert.doesNotMatch(content, fictionalApi, file);
    for (const match of content.matchAll(/\]\((\/[^)#]*)(?:#[^)]*)?\)/gu)) {
      assert.ok(routes.has(match[1]), `${file}: unresolved ${match[1]}`);
    }
  }
});
