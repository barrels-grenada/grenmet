// The rollback guides tell a person what to type into the Deploy workflow's
// `image_tag` box. Each value they name is given to the script that checks the
// box, so a guide cannot drift from what a deploy accepts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = `${root}scripts/production/validate-ref.sh`;
const commit = "0123456789abcdef0123456789abcdef01234567";
const imageTagValue = /image_tag=([^\s`]+)/gu;
const commitPlaceholder = /<commit>/gu;
// The registry has `production-sha-<commit>` tags too. They are not what the
// Deploy box takes, so no guide may tell a reader to use one as "the tag".
const registryTagAsInput = /production-sha-<commit>` tag/u;
// The same wrong instruction in words: "the release tag as ... image tag".
const releaseTagInWords = /release tag[^.]{0,80}?\bas\b[^.]{0,60}?image tag/iu;
const historyFolders = /^(?:archive|releases)\//u;
const whitespace = /\s+/gu;
const rollbackGuides = [
  "deployment.md",
  "operations/incident-runbook.md",
  "operations/launch-day-run-sheet.md",
  "operations/release-runbook.md",
  "operations/run-it-alone.md",
];

const guides = readdirSync(`${root}docs`, { recursive: true })
  .filter((file) => file.endsWith(".md") && !historyFolders.test(file))
  .map((file) => ({
    file,
    text: readFileSync(`${root}docs/${file}`, "utf8").replace(whitespace, " "),
  }));

const accepts = (tag) =>
  spawnSync("bash", [script], {
    env: {
      DEPLOY_ENV: "staging",
      GITHUB_REF: "refs/heads/staging",
      GITHUB_SHA: commit,
      INPUT_TAG: tag,
      PATH: process.env.PATH,
    },
  }).status === 0;

test("the script takes the commit tag and refuses the registry tag", () => {
  assert.equal(accepts(`sha-${commit}`), true);
  assert.equal(accepts(`production-sha-${commit}`), false);
});

test("every image_tag value in the guides is one the script accepts", () => {
  for (const { file, text } of guides) {
    for (const [, value] of text.matchAll(imageTagValue)) {
      assert.ok(
        accepts(value.replace(commitPlaceholder, commit)),
        `docs/${file}: validate-ref.sh refuses image_tag=${value}`
      );
    }
    assert.ok(
      !registryTagAsInput.test(text),
      `docs/${file}: names the registry tag where image_tag is meant`
    );
  }
});

test("no guide offers the release tag as the image tag", () => {
  for (const { file, text } of guides) {
    assert.ok(
      !releaseTagInWords.test(text),
      `docs/${file}: offers the release tag as the image tag`
    );
  }
});

test("each rollback guide names the image_tag value", () => {
  for (const name of rollbackGuides) {
    const guide = guides.find(({ file }) => file === name);
    assert.ok(guide?.text.includes("image_tag=sha-<commit>"), name);
    assert.ok(guide.text.includes("git rev-parse vX.Y.Z^{commit}"), name);
  }
});
