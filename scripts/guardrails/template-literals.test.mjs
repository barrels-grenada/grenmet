import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const MISSING_SUFFIX = /[\w-]\s*=\s*\{\s*(["'`])[\w-]+-\1\s*\}/u;

function damagedLines(text) {
  return text
    .split("\n")
    .flatMap((line, index) => (MISSING_SUFFIX.test(line) ? [index + 1] : []));
}

test("detects a missing JSX suffix before and after formatting", () => {
  const expression = "group.id";
  assert.deepEqual(
    damagedLines(
      [
        '<section aria-labelledby={"setup-"}>',
        "  <h2 id={`setup-`}>Title</h2>",
        `  <h2 id={\`setup-\${${expression}}\`}>Title</h2>`,
        '  <input placeholder={"-"} id={"setup-main"} />',
        "</section>",
      ].join("\n")
    ),
    [1, 2]
  );
});

test("JSX files preserve template suffixes", () => {
  // Every file, not the branch diff: the same answer on a shallow checkout.
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "*.tsx",
      "*.jsx",
    ],
    { cwd: REPO_ROOT, encoding: "utf8" }
  )
    .split("\0")
    .filter((path) => path && existsSync(join(REPO_ROOT, path)));
  const found = [];
  for (const path of paths) {
    const text = readFileSync(join(REPO_ROOT, path), "utf8");
    for (const line of damagedLines(text)) {
      found.push(`${path}:${line}`);
    }
  }
  assert.deepEqual(
    found,
    [],
    `Possible lost interpolation. Check the diff and use a quoted heredoc (<<'EOF').\n${found.join("\n")}`
  );
});
