// Point-in-time recovery (#2195, docs/operations/pitr.md): what the workflows must
// pass to a deploy, and that the image outside the release is scanned.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const deploy = read(".github/workflows/deploy.yml");
const scan = read(".github/workflows/recovery-image-scan.yml");
const REQUIRED = /\$\{(PITR_[A-Z0-9_]+):\?/gu;
const SECRET = /^PITR_(?:R2_|WALG_PGP_)/u;
const RUN_STEP = /id: approved\n {8}run: \|\n((?: {10}.*\n|\n)+)/u;
const LINE_START = /^ {2}(?=\S)/mu;
const expression = (name) => `\${{ ${name} }}`;

test("a deploy gets the recovery switch and every value the overlay requires", () => {
  const overlay = read("infra/docker/docker-compose.pitr.yml");
  const names = [...overlay.matchAll(REQUIRED)].map((match) => match[1]);
  assert.ok(names.length >= 7, `found ${names}`);
  for (const name of ["PITR_ENABLED", ...names]) {
    // The image comes from a reviewed file, never from a setting.
    if (name === "PITR_POSTGRES_IMAGE") {
      assert.equal(deploy.includes(name), false);
      continue;
    }
    // GitHub hides secrets in the public logs, not variables.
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
  assert.ok(
    job("published").includes(
      `image: ${expression("steps.approved.outputs.image")}`
    )
  );
  assert.ok(job("published").includes("source: remote"));
});

test("the recovery image scan never publishes an image", () => {
  assert.ok(job("build").includes("push: false"));
  assert.equal(scan.includes("push: true"), false);
  assert.equal(scan.includes("packages: write"), false);
});

/** Runs the step that reads the approved image, on a file with this text. */
function approved(text) {
  const directory = mkdtempSync(join(tmpdir(), "recovery-image-"));
  try {
    mkdirSync(join(directory, "scripts/production"), { recursive: true });
    if (text !== null)
      writeFileSync(
        join(directory, "scripts/production/recovery-image.txt"),
        text
      );
    const [, body] = RUN_STEP.exec(job("published"));
    const { status } = spawnSync("bash", ["-eo", "pipefail", "-c", body], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
      },
    });
    return status === 0
      ? readFileSync(join(directory, "output"), "utf8")
      : "refused";
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the daily scan takes the approved digest, and only that", () => {
  const image = `ghcr.io/barrels-grenada/postgres-walg@sha256:${"c".repeat(64)}`;
  for (const [text, expected] of [
    [null, "image=\n"],
    ["# none yet\n", "image=\n"],
    [`# approved\n\n${image}\n`, `image=${image}\n`],
    [`${image}\n${image}\n`, "refused"],
    ["ghcr.io/barrels-grenada/postgres-walg:latest\n", "refused"],
    [`${image.replace("barrels-grenada", "someone")}\n`, "refused"],
  ])
    assert.equal(approved(text), expected, String(text));
});

test("the scan reads the file that deploys read", () => {
  const settings = read("scripts/production/render-env.py");
  if (!settings.includes("PITR_ENABLED")) return;
  assert.ok(settings.includes('"recovery-image.txt"'));
  assert.ok(read("scripts/production/recovery-image.txt"));
});
