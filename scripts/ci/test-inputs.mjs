// Files a package's tests read outside the package and its workspace
// dependencies. Turbo cannot know about them: unless the package's turbo.json
// lists them as `test` inputs, a pull request that changes only such a file
// skips the suite (`--affected`) and the merge queue fails on it instead, and a
// cached pass can hide the failure. This finds them in the test sources.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { workspaceGraph } from "./select-images.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TEST_FILE = /\.test\.(?:[cm]?[jt]sx?)$/u;
const SKIPPED = new Set(["node_modules", "dist", "out", ".next", "e2e"]);
// A quoted path: "../../x/y.ts", "apps/web/hr/wrangler.jsonc", "infra/x.yml".
const QUOTED_PATH = /["'`]((?:\.{1,2}\/|[\w.@-]+\/)[^"'`\s$*]*\.\w+)["'`]/gu;

const COMMENT_LINE = /^\s*(?:\/\/|\/?\*).*$/gmu;

function* testFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) yield* testFiles(path);
    } else if (TEST_FILE.test(entry.name)) yield path;
  }
}

/** Every workspace package `dir` depends on, directly or not, and itself. */
export function closureOf(dir, graph) {
  const found = new Set([dir]);
  for (const current of found)
    for (const next of graph.dependencies.get(current) ?? []) found.add(next);
  return found;
}

/** Repository files named in `source` that exist, as repository paths. */
export function namedFiles(source, { file, packageDir, root = ROOT }) {
  const found = new Set();
  for (const [, name] of source
    .replaceAll(COMMENT_LINE, "")
    .matchAll(QUOTED_PATH))
    for (const base of [dirname(file), packageDir, root]) {
      const full = resolve(base, name);
      if (!full.startsWith(root) || full.includes(`${sep}node_modules${sep}`))
        continue;
      if (existsSync(full) && statSync(full).isFile()) {
        found.add(relative(root, full).replaceAll(sep, "/"));
        break;
      }
    }
  return found;
}

/** [{ dir, test, file }]: each outside file a test names. */
export function outsideReads(root = ROOT) {
  const graph = workspaceGraph(root);
  const reads = [];
  for (const dir of graph.dirs) {
    const inside = [...closureOf(dir, graph)].map((path) => `${path}/`);
    const packageDir = join(root, dir);
    for (const file of testFiles(packageDir))
      for (const name of namedFiles(readFileSync(file, "utf8"), {
        file,
        packageDir,
        root,
      }))
        if (!inside.some((prefix) => name.startsWith(prefix)))
          reads.push({ dir, test: relative(root, file), file: name });
  }
  return reads;
}

/** Package directory → the repository files Turbo hashes for its `test` task. */
export function testInputs(root = ROOT) {
  const text = execFileSync(
    join(root, "node_modules/.bin/turbo"),
    ["run", "test", "--dry=json"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1024 ** 3,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
    }
  );
  const { tasks } = JSON.parse(text.slice(text.indexOf("{")));
  return new Map(
    tasks
      .filter(({ task }) => task === "test")
      .map(({ directory, inputs }) => [
        directory,
        new Set(
          Object.keys(inputs).map((name) =>
            relative(root, resolve(root, directory, name)).replaceAll(sep, "/")
          )
        ),
      ])
  );
}
