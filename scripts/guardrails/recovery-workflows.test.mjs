// Point-in-time recovery (#2195, docs/operations/pitr.md): what the workflows must
// pass to a deploy, and that the image outside the release is scanned.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const deploy = read(".github/workflows/deploy.yml");
const scan = read(".github/workflows/recovery-image-scan.yml");
const REQUIRED = /\$\{(PITR_[A-Z0-9_]+):\?/gu;
const SECRET = /^PITR_R2_/u;
const LINE_START = /^ {2}(?=\S)/mu;
const expression = (name) => `\${{ ${name} }}`;

test("a deploy gets the recovery switch and every value the overlay requires", () => {
  const overlay = read("infra/docker/docker-compose.pitr.yml");
  const names = [...overlay.matchAll(REQUIRED)].map((match) => match[1]);
  assert.ok(names.length >= 7, `found ${names}`);
  for (const name of ["PITR_ENABLED", ...names]) {
    // The bucket's address and key pair are secrets; a variable shows in public logs.
    const source = SECRET.test(name) ? "secrets" : "vars";
    const line = `${name}: ${expression(`${source}.${name}`)}`;
    assert.equal(deploy.split(line).length - 1, 1, line);
  }
});

const job = (name) =>
  scan
    .split("\njobs:\n")[1]
    .split(LINE_START)
    .find((block) => block.startsWith(`${name}:`));

test("the recovery image is scanned when it changes and every day once published", () => {
  assert.ok(scan.includes("- infra/postgres/pitr/**"));
  assert.ok(scan.includes("  schedule:\n"));
  for (const name of ["build", "published"]) {
    assert.ok(job(name).includes("uses: ./.github/actions/scan-image"), name);
    assert.equal(job(name).includes("continue-on-error"), false, name);
  }
  // The scan reads the image deploys use, not a tag that can move.
  assert.ok(
    job("published").includes(
      `image: ${expression("vars.PITR_POSTGRES_IMAGE")}`
    )
  );
  assert.ok(job("published").includes("source: remote"));
});

test("the recovery image scan never publishes an image", () => {
  assert.ok(job("build").includes("push: false"));
  assert.equal(scan.includes("push: true"), false);
  assert.equal(scan.includes("packages: write"), false);
});
