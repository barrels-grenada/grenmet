import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const FONT_IMPORT =
  /\bimport\s+(\{[^}]*\}|[\w$]+)\s+from\s+["']next\/font\/(?:google|local)["']/gu;
// The last name in each binding is the local name, including aliases.
const BINDING = /([\w$]+)\s*(?=,|\}|$)/gu;
const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu;
const NON_NEWLINE = /[^\n]/gu;
const CALL = /([\w$]+)\s*\(/gu;
const FALLBACK = /(?:\bfallback|["']fallback["'])\s*:\s*\[([^\]]*)\]/u;
const GENERAL_FAMILY =
  /(?:^|,)\s*["'](?:sans-serif|serif|monospace)["']\s*,?\s*$/u;

function fontNames(source) {
  const names = new Set();
  for (const [, bindings] of source.matchAll(FONT_IMPORT)) {
    for (const [, name] of bindings.matchAll(BINDING)) {
      names.add(name);
    }
  }
  return names;
}

test("every next/font fallback ends in a generic font family", () => {
  const files = globSync(
    "{apps/web,apps/pwa,packages}/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}",
    {
      cwd: root,
      withFileTypes: true,
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/out/**",
        "**/coverage/**",
        "**/src/gen/**",
      ],
    }
  );
  const failures = [];
  let calls = 0;
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path);
    const text = readFileSync(path, "utf8");
    if (!text.includes("next/font/")) continue;
    const source = text.replace(COMMENTS, (comment) =>
      comment.replace(NON_NEWLINE, " ")
    );
    const names = fontNames(source);
    for (const call of source.matchAll(CALL)) {
      if (!names.has(call[1])) continue;
      calls++;
      const options = source.slice(call.index, source.indexOf(")", call.index));
      const fallback = FALLBACK.exec(options)?.[1] ?? "";
      if (!GENERAL_FAMILY.test(fallback)) {
        const line = source.slice(0, call.index).split("\n").length;
        failures.push(`${file}:${line} ${call[1]} needs a generic fallback`);
      }
    }
  }
  assert.ok(calls > 0, "no next/font calls found");
  assert.deepEqual(failures, []);
});
