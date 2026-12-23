// Guards the role agents in .claude/agents/. A role is only a role if its tool
// list matches its job: reviewers must not be able to edit, and every path a
// role tells the agent to read must exist.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const agentsDir = join(repoRoot, ".claude", "agents");
// No "inherit": a role on inherit runs on whatever the orchestrator runs on,
// usually the most expensive model (#2761).
const MODELS = new Set(["opus", "sonnet", "haiku", "fable"]);
const EFFORTS = new Set(["low", "medium", "high"]);
const HAND_BACK =
  /Hand back[^\n]*`docs\/agents\/roles\.md` \(Hand-back format\)/u;
const rolesDoc = readFileSync(
  join(repoRoot, "docs", "agents", "roles.md"),
  "utf8"
);
const READ_ONLY_ROLES = new Set([
  "planner",
  "architect",
  "code-reviewer",
  "security-reviewer",
]);
const EDITING_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const MAX_BODY_LINES = 40;
const NAME_PATTERN = /^[a-z]+(-[a-z]+)*$/u;
const DELEGATE_PATTERN = /Use proactively|Use when/u;
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u;
const PATH_IN_BACKTICKS = /`((?:[\w.-]+\/)+[\w.<>-]*(?:\.\w+)?)`/gu;

function load(file) {
  const source = readFileSync(join(agentsDir, file), "utf8");
  const match = FRONTMATTER.exec(source);
  assert.ok(match, `${file}: missing frontmatter`);
  const fields = Object.fromEntries(
    match[1].split("\n").map((line) => {
      const index = line.indexOf(":");
      return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
    })
  );
  return { fields, body: match[2], file };
}

const files = readdirSync(agentsDir).filter((f) => f.endsWith(".md"));
const agents = files.map(load);

test("the company roles exist", () => {
  const names = agents.map((a) => a.fields.name).sort();
  assert.deepEqual(names, [
    "api-engineer",
    "architect",
    "builder",
    "code-reviewer",
    "designer",
    "integrator",
    "planner",
    "security-reviewer",
  ]);
});

for (const { fields, body, file } of agents) {
  test(`${file}: frontmatter is complete and consistent`, () => {
    assert.equal(
      fields.name,
      file.slice(0, -".md".length),
      "name must equal the file name"
    );
    assert.match(fields.name, NAME_PATTERN);
    assert.ok(
      fields.description.length >= 40 && fields.description.length <= 1024
    );
    assert.match(fields.description, DELEGATE_PATTERN, "say when to delegate");
    assert.ok(
      MODELS.has(fields.model),
      `model must be opus, sonnet or haiku, not ${fields.model}`
    );
    assert.ok(EFFORTS.has(fields.effort), "set effort: low, medium or high");
    assert.ok(
      fields.tools?.length > 0,
      "list tools explicitly; never inherit all"
    );
  });

  test(`${file}: stays short enough to be read every time`, () => {
    assert.ok(body.trim().split("\n").length <= MAX_BODY_LINES);
  });

  test(`${file}: every repo path it names exists`, () => {
    for (const [, path] of body.matchAll(PATH_IN_BACKTICKS)) {
      if (
        path.includes("<") ||
        path.startsWith("src/") ||
        path.startsWith("tests/")
      )
        continue;
      if (path.endsWith("scripts/lint.sh")) continue; // run from apps/api/fastapi
      assert.ok(
        existsSync(join(repoRoot, path)),
        `${file} names a missing path: ${path}`
      );
    }
  });

  test(`${file}: tool list matches the role`, () => {
    const tools = fields.tools.split(",").map((t) => t.trim());
    if (READ_ONLY_ROLES.has(fields.name)) {
      for (const tool of EDITING_TOOLS) {
        assert.ok(
          !tools.includes(tool),
          `${fields.name} must not have ${tool}`
        );
      }
    }
    if (["planner", "architect"].includes(fields.name)) {
      assert.ok(
        !tools.includes("Bash"),
        `${fields.name} designs; it needs no shell`
      );
    }
  });
}

for (const { fields, body, file } of agents) {
  test(`${file}: model and effort match the table in docs/agents/roles.md`, () => {
    const row = rolesDoc
      .split("\n")
      .find((line) => line.startsWith(`| \`${fields.name}\` |`));
    assert.ok(row, `roles.md has no row for ${fields.name}`);
    const cells = row.split("|").map((cell) => cell.trim());
    assert.equal(cells.at(-3), fields.model, "model differs from roles.md");
    assert.equal(cells.at(-2), fields.effort, "effort differs from roles.md");
  });

  test(`${file}: ends with the shared hand-back format`, () => {
    assert.match(body, HAND_BACK, "point to the Hand-back format in roles.md");
  });
}

test("roles.md defines the hand-back format and the escalation rule", () => {
  assert.ok(rolesDoc.includes("### Hand-back format"));
  assert.ok(rolesDoc.includes("### Choosing the model"));
});

test("reviewers are told never to change a checkout", () => {
  for (const name of ["code-reviewer", "security-reviewer"]) {
    const brief = agents.find((a) => a.fields.name === name);
    assert.ok(
      brief.body.includes("Never change any checkout"),
      `${name} must forbid changing a checkout`
    );
    for (const word of ["`git checkout`", "`reset`", "`stash`", "`commit`"]) {
      assert.ok(brief.body.includes(word), `${name} must name ${word}`);
    }
  }
});

test("integrator makes one pull request", () => {
  const brief = agents.find((a) => a.fields.name === "integrator");
  assert.ok(brief.body.includes("one branch and one pull request"));
});

// The Skill tool lets a writing role call skills that merge or release, so
// every brief of a role that may write says where it stops.
const STOPS_AT_PR =
  "Stop at the open pull request; never merge, release or deploy; review goes to `code-reviewer` and `security-reviewer`.";

test("every role that may write stops at the open pull request", () => {
  const writers = agents.filter((a) => !READ_ONLY_ROLES.has(a.fields.name));
  assert.ok(writers.length > 0);
  for (const { fields, body } of writers) {
    assert.ok(body.includes(STOPS_AT_PR), `${fields.name}: ${STOPS_AT_PR}`);
  }
});

// Every tool a role may hold. A tool that sends, publishes, saves or deletes
// is never on this list; a new tool needs a reviewed line here.
const ALLOWED_TOOLS = new Set([
  "Read",
  "Grep",
  "Glob",
  "Edit",
  "Write",
  "Bash",
  "Skill",
  "ToolSearch",
  "WebSearch",
  "WebFetch",
  "mcp__claude_ai_Mobbin__search_screens",
  "mcp__claude_ai_Mobbin__search_flows",
  "mcp__claude_ai_Mobbin__search_sections",
  "mcp__claude_ai_Mobbin__list_collections",
  "mcp__claude_ai_Mobbin__get_collection_contents",
]);

// Tools that reach outside the repository, and the one that loads them.
const DESIGNER_ONLY = /^(?:ToolSearch|WebSearch|WebFetch|mcp__.*)$/u;

test("no role holds a tool that sends, publishes or deletes", () => {
  for (const { fields } of agents) {
    for (const tool of fields.tools.split(",").map((t) => t.trim())) {
      assert.ok(
        ALLOWED_TOOLS.has(tool),
        `${fields.name} must not have ${tool}`
      );
      assert.ok(
        fields.name === "designer" || !DESIGNER_ONLY.test(tool),
        `only the designer may have ${tool}, not ${fields.name}`
      );
    }
  }
});

const WRITING_ROLES = ["api-engineer", "builder", "designer", "integrator"];
const SKILLS_DIR = join(repoRoot, ".claude", "skills");
const SKILLS_PART = /^Skills \(invoke[^\n]*\n((?:- [^\n]*\n)+)/mu;
const SKILL_NAME = /`([a-z]+(?:-[a-z]+)*)`/gu;
const SKILL_PATH = /`\.claude\/skills\/([a-z-]+)\/SKILL\.md`/gu;
const LEAD_TABLE = /## Who uses which skill\n([\s\S]*?)\n## /u;
const MAX_SKILL_LINES = 5;
const LIST_SEPARATORS = /[[\],\s]+/u;
// The skills a role may load at the start; every other role loads none.
const PRELOADED = { "api-engineer": ["api-change"] };
const names = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
const skillLines = (body) =>
  (SKILLS_PART.exec(body)?.[1] ?? "").trim().split("\n").filter(Boolean);

/** The repository skills a brief names; "Only if installed" lines are not ours. */
const skillsOf = ({ fields, body }) => [
  ...names(
    skillLines(body)
      .filter((line) => !line.startsWith("- Only if installed"))
      .join("\n"),
    SKILL_NAME
  ),
  ...names(body, SKILL_PATH),
  ...(fields.skills ?? "").split(LIST_SEPARATORS).filter(Boolean),
];

const leadSkills = () => {
  const skill = readFileSync(
    join(SKILLS_DIR, "team-roles", "SKILL.md"),
    "utf8"
  );
  const table = LEAD_TABLE.exec(skill)?.[1] ?? "";
  return table
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .flatMap((line) => names(line, SKILL_NAME));
};

test("writing roles have the Skill tool and a short Skills part; reading roles have neither", () => {
  for (const { fields, body } of agents) {
    const has = fields.tools
      .split(",")
      .map((t) => t.trim())
      .includes("Skill");
    const writes = WRITING_ROLES.includes(fields.name);
    assert.equal(writes, !READ_ONLY_ROLES.has(fields.name), fields.name);
    assert.equal(has, writes, `${fields.name}: Skill tool`);
    assert.deepEqual(
      (fields.skills ?? "").split(LIST_SEPARATORS).filter(Boolean),
      PRELOADED[fields.name] ?? [],
      `${fields.name}: skills loaded at the start`
    );
    const count = skillLines(body).length;
    assert.ok(
      writes ? count > 0 && count <= MAX_SKILL_LINES : count === 0,
      `${fields.name}: ${count} skill lines`
    );
  }
});

test("every repository skill that a role or the lead table names exists", () => {
  for (const name of [...agents.flatMap(skillsOf), ...leadSkills()]) {
    assert.ok(
      existsSync(join(SKILLS_DIR, name, "SKILL.md")),
      `no such skill: ${name}`
    );
  }
});

test("every skill in the repository has a user", () => {
  const used = new Set([...agents.flatMap(skillsOf), ...leadSkills()]);
  const unused = readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !used.has(entry.name))
    .map((entry) => entry.name);
  assert.deepEqual(
    unused,
    [],
    "name each skill in a role brief or in the team-roles table"
  );
});

test("designer can look for references on the web", () => {
  const { tools } = agents.find((a) => a.fields.name === "designer").fields;
  assert.ok(tools.split(",").some((t) => t.trim() === "WebSearch"));
});

test("designer never invents an API field", () => {
  const brief = agents.find((a) => a.fields.name === "designer");
  assert.ok(brief.body.includes("Never invent an API field"));
});

// Two engineers in one worktree overwrite each other's files and commits.
test("team-roles keeps one writer per worktree", () => {
  const skill = readFileSync(
    join(repoRoot, ".claude", "skills", "team-roles", "SKILL.md"),
    "utf8"
  );
  assert.ok(skill.includes("Never two writers in one worktree"));
});

test("the shared team-roles skill names every role, so Codex can use them too", () => {
  const skill = readFileSync(
    join(repoRoot, ".claude", "skills", "team-roles", "SKILL.md"),
    "utf8"
  );
  for (const { fields } of agents) {
    assert.ok(
      skill.includes(`\`${fields.name}\``),
      `team-roles does not mention ${fields.name}`
    );
  }
});
