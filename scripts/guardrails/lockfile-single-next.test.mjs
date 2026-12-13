// One copy of `next` per version in the lockfile (#3399).
//
// pnpm makes a separate `next@<version>(...)` snapshot for each distinct set of
// peers an app resolves: here the optional `@babel/core` (7 or 8) that
// styled-jsx accepts and the `supports-color` under it. With two snapshots, an
// app can load a different copy of `next` than its dependencies do, and
// `headers()` then fails with "called outside a request scope" (account, #3328).
// A plain `pnpm install` that re-resolves the lockfile can bring the split back
// without any package.json change, so this fails the build when it happens.
//
// To fix a failure: point the odd importer at the same `next@<version>(...)`
// string the other apps use (the importer's `version:` line for `next`, and for
// `@sentry/nextjs` and `@opennextjs/cloudflare` where it has them), then run
// `pnpm install --frozen-lockfile` to check it. Do not delete the lockfile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SNAPSHOT_KEY = /^ {2}next@(\d[^()\s:]*)\(/u;

/** The `next@<version>(...)` keys in the lockfile's snapshots section. */
export function nextSnapshots(lockfile) {
  const start = lockfile.indexOf("\nsnapshots:");
  assert.ok(start !== -1, "pnpm-lock.yaml has no snapshots section");
  const byVersion = new Map();
  for (const line of lockfile.slice(start).split("\n")) {
    const match = SNAPSHOT_KEY.exec(line);
    if (match) {
      const keys = byVersion.get(match[1]) ?? [];
      keys.push(line.trim());
      byVersion.set(match[1], keys);
    }
  }
  return byVersion;
}

test("the lockfile holds one copy of next per version", () => {
  const lockfile = readFileSync(
    new URL("../../pnpm-lock.yaml", import.meta.url),
    "utf8"
  );
  const found = nextSnapshots(lockfile);
  assert.ok(found.size > 0, "no next snapshot found: the pattern is stale");
  for (const [version, keys] of found) {
    assert.equal(
      keys.length,
      1,
      `next@${version} has ${keys.length} copies (see the file header):\n${keys.join("\n")}`
    );
  }
});

test("the check sees a second copy", () => {
  const lockfile = [
    "importers: {}",
    "",
    "snapshots:",
    "",
    "  next@16.5.0(@babel/core@7.29.7(supports-color@8.1.1))(react@19.3.1):",
    "    dependencies: {}",
    "",
    "  next@16.5.0(@babel/core@8.0.10)(react@19.3.1):",
    "    dependencies: {}",
    "",
  ].join("\n");
  assert.equal(nextSnapshots(lockfile).get("16.5.0")?.length, 2);
});
