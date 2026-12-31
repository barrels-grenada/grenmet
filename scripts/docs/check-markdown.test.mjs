import assert from "node:assert/strict";
import test from "node:test";
import {
  checkDocMetadata,
  checkMarkdown,
  checkRepository,
  checkSkillFrontmatter,
} from "./check-markdown.mjs";

const rules = (text, options) =>
  checkMarkdown(text, options).map((violation) => violation.rule);

test("a fence without a language is flagged; labelled fences pass", () => {
  assert.deepEqual(rules("# T\n\n```\nplain\n```\n"), ["fence-language"]);
  assert.deepEqual(rules("# T\n\n```text\nplain\n```\n"), []);
  assert.deepEqual(rules("# T\n\n~~~bash\nls\n~~~\n"), []);
});

test("closing fences and nested longer fences are not mistaken for openings", () => {
  const nested = "# T\n\n````markdown\n```\ninner\n```\n````\n";
  assert.deepEqual(rules(nested), []);
});

test("comment lines inside code are not headings", () => {
  assert.deepEqual(rules("# T\n\n```bash\n# not a heading\nls\n```\n"), []);
});

test("a second H1 and skipped heading levels are flagged", () => {
  assert.deepEqual(rules("# A\n\n# B\n"), ["single-h1"]);
  assert.deepEqual(rules("# A\n\n### C\n"), ["heading-skip"]);
  assert.deepEqual(rules("# A\n\n## B\n\n### C\n\n## D\n"), []);
});

test("locked upstream skills can skip the fence rule", () => {
  assert.deepEqual(rules("# T\n\n```\nx\n```\n", { skipFences: true }), []);
});

test("skill frontmatter needs a name matching its folder and a description", () => {
  const good = "---\nname: tdd\ndescription: Test-driven development.\n---\n";
  assert.deepEqual(checkSkillFrontmatter(good, "tdd"), []);
  assert.deepEqual(
    checkSkillFrontmatter(good, "other").map((v) => v.rule),
    ["skill-name"]
  );
  assert.deepEqual(
    checkSkillFrontmatter("---\nname: tdd\n---\n", "tdd").map((v) => v.rule),
    ["skill-description"]
  );
  assert.equal(checkSkillFrontmatter("# no frontmatter", "tdd").length, 2);
});

test("every tracked Markdown file in the repository follows the conventions", () => {
  const { checked, results } = checkRepository();
  assert.ok(checked > 200, `expected to check the repo, saw ${checked} files`);
  assert.deepEqual(
    results.map((r) => `${r.file}:${r.line} [${r.rule}] ${r.message}`),
    []
  );
});

test("a doc must show Status, Owner and Last updated near the top", () => {
  const complete =
    "# T\n\n**Status:** Active  \n**Owner:** Barrels  \n**Last updated:** 2026-10-13\n";
  assert.deepEqual(checkDocMetadata(complete), []);
  const plain =
    "# T\n\nStatus: draft\nOwner: GAA/GMS\nLast updated: 2026-10-13\n";
  assert.deepEqual(checkDocMetadata(plain), []);

  const missing = checkDocMetadata("# T\n\n**Owner:** Barrels\n");
  assert.deepEqual(
    missing.map((v) => v.message),
    ["docs need Status near the top", "docs need Last updated near the top"]
  );
  assert.equal(checkDocMetadata("# T\n\nno metadata").length, 3);
});

test("metadata far below the header does not count, and frontmatter docs are exempt", () => {
  const late = `# T\n${"filler\n".repeat(40)}**Status:** x\n**Owner:** y\n**Last updated:** z\n`;
  assert.equal(checkDocMetadata(late).length, 3);
  assert.deepEqual(checkDocMetadata("---\ntitle: x\n---\n# T\n"), []);
});
