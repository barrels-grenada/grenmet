import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("copy-iwxxm-schemas.sh", import.meta.url));

/** Runs the script against a local Git repository that has the tag `v1`. */
function copy(t, { files, tag = "v1" }) {
  const dir = mkdtempSync(join(tmpdir(), "copy-iwxxm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repository = join(dir, "repository");
  mkdirSync(join(repository, "outer/deep"), { recursive: true });
  writeFileSync(join(repository, "a.xsd"), "alpha");
  writeFileSync(join(repository, "outer/deep/b.xsd"), "beta");
  writeFileSync(join(repository, "extra.xsd"), "not in the manifest");
  // As upstream does: the release archive leaves this folder out, a clone does not.
  writeFileSync(join(repository, ".gitattributes"), "outer export-ignore\n");
  const git = (...args) =>
    execFileSync("git", [
      "-C",
      repository,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]);
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "--message", "schemas");
  git("tag", "v1");

  const manifest = join(dir, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      source: `file://${repository}`,
      tag,
      files: Object.fromEntries(files.map((name) => [name, "sha"])),
    })
  );
  const destination = join(dir, "schemas/2025-2");
  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, "old.xsd"), "old");
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      IWXXM_MANIFEST: manifest,
      IWXXM_DESTINATION: destination,
      IWXXM_RETRY_SECONDS: "0",
    },
  });
  return { result, destination };
}

test("copies exactly the files that the manifest names", (t) => {
  const { result, destination } = copy(t, {
    files: ["a.xsd", "outer/deep/b.xsd"],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(destination, "a.xsd"), "utf8"), "alpha");
  assert.equal(
    readFileSync(join(destination, "outer/deep/b.xsd"), "utf8"),
    "beta"
  );
  assert.ok(!existsSync(join(destination, "extra.xsd")));
  assert.ok(!existsSync(join(destination, "old.xsd")));
});

test("a failed copy warns, passes and leaves the old files alone", (t) => {
  for (const options of [
    { files: ["a.xsd"], tag: "missing" },
    { files: ["a.xsd", "missing.xsd"] },
  ]) {
    const { result, destination } = copy(t, options);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes("::warning::"), result.stdout);
    assert.ok(existsSync(join(destination, "old.xsd")));
    assert.ok(!existsSync(join(destination, "a.xsd")));
  }
});
