// Two harness rules that used to be prose only (#2764, from the #2752 audit):
//  1. A role brief or skill that tells an agent to run a heavy command must
//     mention the wrapper `~/.local/bin/heavy` (limited by its HEAVY_SLOTS).
//  2. No script or agent doc shows a `pgrep -f` wait loop: the pattern matches
//     the loop's own command line, so it never ends (it froze the only heavy
//     slot for 20 minutes, #2125).

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HEAVY_COMMAND =
  /\b(?:pytest|pnpm (?:install|test|type-check|build|verify:changed|fix:changed)|turbo run (?:test|build|type-check)|uv sync|\.\/scripts\/lint\.sh|alembic upgrade)\b/u;
const WRAPPER = /\.local\/bin\/heavy/u;
const PGREP_LOOP = /\b(?:until|while)\b[^\n]*\bpgrep\b/u;
const WAIT_DOCS = ["scripts", "docs/agents", ".claude/agents", ".claude/skills"];

function walk(dir, keep) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules") return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full, keep);
    return keep(full) ? [full] : [];
  });
}

export function agentFiles() {
  return [
    ...walk(join(repoRoot, ".claude", "agents"), (f) => f.endsWith(".md")),
    ...walk(join(repoRoot, ".claude", "skills"), (f) => f.endsWith("SKILL.md")),
  ];
}

/** Lines that show a pgrep wait loop; prose that merely names one is allowed. */
export function pgrepLoops(text) {
  const loops = [];
  let fenced = false;
  text.split("\n").forEach((line, index) => {
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    if (fenced && PGREP_LOOP.test(line)) loops.push(index + 1);
  });
  return loops;
}

test("a brief or skill that runs a heavy command names the heavy wrapper", () => {
  const missing = agentFiles()
    .filter((file) => {
      const text = readFileSync(file, "utf8");
      return HEAVY_COMMAND.test(text) && !WRAPPER.test(text);
    })
    .map((file) => relative(repoRoot, file));
  assert.deepEqual(
    missing,
    [],
    `These files tell an agent to run tests, builds or installs but never mention ~/.local/bin/heavy. How to fix: add the line "run heavy commands through \`~/.local/bin/heavy\`, one at a time".\n${missing.join("\n")}`
  );
});

test("pgrep loop detector", () => {
  assert.deepEqual(pgrepLoops("x\n```bash\nuntil ! pgrep -f foo; do sleep 1; done\n```"), [3]);
  assert.deepEqual(pgrepLoops("Never use until ! pgrep -f in prose."), []);
});

test("no script or agent doc shows a pgrep wait loop", () => {
  const files = WAIT_DOCS.flatMap((dir) =>
    walk(join(repoRoot, dir), (f) => /\.(?:md|sh|mjs)$/u.test(f) && !f.endsWith(".test.mjs"))
  );
  const found = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const lines = /\.(?:sh|mjs)$/u.test(file)
      ? text.split("\n").flatMap((l, i) => (PGREP_LOOP.test(l) ? [i + 1] : []))
      : pgrepLoops(text);
    for (const line of lines) found.push(`${relative(repoRoot, file)}:${line}`);
  }
  assert.deepEqual(
    found,
    [],
    `A 'pgrep -f' wait loop matches its own command line and never ends. How to fix: wait on a PID you hold (wait $pid, tail --pid=$pid -f /dev/null) or poll a log file with a bounded loop.\n${found.join("\n")}`
  );
});
