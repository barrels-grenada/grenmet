import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { imageRepositories } from "./promote-images.mjs";
import { pagesSites } from "./release-scope.mjs";
import {
  ACCEPTANCE_PHASE,
  acceptedRelease,
  contractMigrations,
  decide,
  earlierReleases,
  GUARD_INPUT,
  hasStaleRollbackGuard,
  MIGRATION_PATHS,
  previousRelease,
  releaseDigests,
} from "./rollback-decision.mjs";

const MAIN = "apps/api/fastapi/alembic/versions/2026-12-01_add_table.py";
const CONTRACT = "apps/api/fastapi/alembic/versions/2026-12-02_drop_column.py";
const DOMAIN = "apps/api/fastapi/src/wxwatch/migrations/versions/0008_drop.py";
const NOT_A_TAG = /Not a vX\.Y\.Z release tag/u;
const NO_API_IMAGE = /has no accepted images/u;
const BAD_REVISION = /bad revision/u;
const IS_ACCEPTED_REQUIRED = /isAccepted is required/u;
const digest = (n) => `sha256:${String(n).repeat(64).slice(0, 64)}`;

const release = (tagName, extra = {}) => ({
  tagName,
  isDraft: false,
  isPrerelease: false,
  ...extra,
});

const RELEASES = [
  release("v1.18.0", { isDraft: true }),
  release("v1.17.0"),
  release("v1.16.1", { isPrerelease: true }),
  release("v1.16.0"),
  release("v1.9.0"),
  release("v0.31"),
];

const GUARDED_DEPLOY = `on:\n  workflow_dispatch:\n    inputs:\n      ${GUARD_INPUT}:\n        type: string\n`;
const UNGUARDED_DEPLOY =
  "on:\n  workflow_dispatch:\n    inputs:\n      image_tag:\n        type: string\n";

/**
 * A git stub: `diff` lists changed migrations, `grep` lists marked ones, `show`
 * returns a release's deploy.yml (with the stale-rollback guard unless told not).
 */
function fakeGit({
  changed = [],
  marked = [],
  grepError = null,
  guarded = true,
  prestart = "",
} = {}) {
  const calls = [];
  const git = (args) => {
    calls.push(args);
    if (args[0] === "show" && args[1].endsWith(":.github/workflows/deploy.yml"))
      return guarded ? GUARDED_DEPLOY : UNGUARDED_DEPLOY;
    if (args[0] === "show" && args[1].endsWith("/scripts/prestart.sh")) {
      if (prestart === null) throw new Error("no such file");
      return prestart;
    }
    if (args[0] === "diff") return changed.map((path) => `${path}\n`).join("");
    if (args[0] === "grep") {
      if (grepError) throw grepError;
      if (marked.length === 0) {
        const error = new Error("no match");
        error.status = 1;
        throw error;
      }
      return marked.map((path) => `${args[4]}:${path}\n`).join("");
    }
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  return { git, calls };
}

test("the previous release skips drafts, prereleases, the failed tag and newer tags", () => {
  assert.equal(previousRelease("v1.17.0", RELEASES), "v1.16.0");
  assert.equal(previousRelease("v1.18.0", RELEASES), "v1.17.0");
  assert.equal(
    previousRelease("v1.17.0", [...RELEASES, release("v1.17.0")]),
    "v1.16.0"
  );
});

test("the previous release orders by version, not by list order or string order", () => {
  const shuffled = [release("v1.9.0"), release("v1.10.0"), release("v1.2.0")];
  assert.equal(previousRelease("v1.11.0", shuffled), "v1.10.0");
  assert.equal(previousRelease("v1.10.0", shuffled), "v1.9.0");
});

test("there is no previous release before the first vX.Y.Z", () => {
  assert.equal(
    previousRelease("v1.0.0", [release("v0.31"), release("v1.0.0")]),
    null
  );
  assert.equal(previousRelease("v1.0.0", []), null);
});

test("a failed tag that is not vX.Y.Z is refused", () => {
  assert.throws(() => previousRelease("v1.17", RELEASES), NOT_A_TAG);
  assert.throws(() => previousRelease("latest", RELEASES), NOT_A_TAG);
});

test("contract migrations are the changed migration files with a CONTRACT marker", () => {
  const { git, calls } = fakeGit({
    changed: [MAIN, CONTRACT, DOMAIN],
    marked: [DOMAIN, CONTRACT],
  });
  assert.deepEqual(contractMigrations("v1.16.0", "v1.17.0", git), [
    CONTRACT,
    DOMAIN,
  ]);
  assert.deepEqual(calls[0], [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    "v1.16.0..v1.17.0",
    "--",
    ...MIGRATION_PATHS,
  ]);
  // The marker is read from the failed release, only in the changed files.
  assert.deepEqual(calls[1], [
    "grep",
    "-l",
    "-E",
    "^CONTRACT = ",
    "v1.17.0",
    "--",
    MAIN,
    CONTRACT,
    DOMAIN,
  ]);
});

test("both the main and the domain Alembic histories are searched", () => {
  assert.ok(MIGRATION_PATHS.includes("apps/api/fastapi/alembic/versions/*.py"));
  assert.ok(
    MIGRATION_PATHS.includes("apps/api/fastapi/src/*/migrations/versions/*.py")
  );
});

test("expand-only migrations and no migrations are not contract migrations", () => {
  assert.deepEqual(
    contractMigrations("v1.16.0", "v1.17.0", fakeGit({ changed: [MAIN] }).git),
    []
  );
  const none = fakeGit();
  assert.deepEqual(contractMigrations("v1.16.0", "v1.17.0", none.git), []);
  assert.equal(none.calls.length, 1, "no grep without changed files");
});

test("a git grep failure other than no match is not taken as safe", () => {
  const broken = new Error("fatal: bad revision");
  broken.status = 128;
  assert.throws(
    () =>
      contractMigrations(
        "v1.16.0",
        "v1.17.0",
        fakeGit({ changed: [MAIN], grepError: broken }).git
      ),
    BAD_REVISION
  );
});

const base = {
  failedTag: "v1.17.0",
  failedPhase: ACCEPTANCE_PHASE,
  alreadyRolledBack: false,
  releases: RELEASES,
  isAccepted: () => true,
};

test("an acceptance failure with expand-only migrations rolls back to the previous release", () => {
  const result = decide({ ...base, git: fakeGit({ changed: [MAIN] }).git });
  assert.equal(result.decision, "rollback");
  assert.equal(result.previousTag, "v1.16.0");
  assert.deepEqual(result.contracts, []);
});

test("a new migration in another database stops the rollback and names the database", () => {
  const eregister = DOMAIN.replace("wxwatch", "eregister");
  const result = decide({
    ...base,
    git: fakeGit({ changed: [MAIN, eregister, DOMAIN, DOMAIN] }).git,
  });
  assert.equal(result.decision, "stop");
  assert.equal(result.previousTag, "v1.16.0");
  assert.ok(result.reason.includes("v1.16.0 does not start"));
  assert.ok(result.reason.includes("(eregister, wxwatch)"));
});

test("a new migration in another database rolls back when the previous release can skip it", () => {
  const prestart = "python -m src.operations.schema_release ahead-others";
  const { git, calls } = fakeGit({ changed: [DOMAIN], prestart });
  const result = decide({ ...base, git });
  assert.equal(result.decision, "rollback");
  // The marker does not show every incompatible change, so a person reads them.
  assert.ok(result.reason.includes(`before you approve, read (${DOMAIN})`));
  assert.ok(calls.some(([, path]) => path?.startsWith("v1.16.0:")));
  const unreadable = fakeGit({ changed: [DOMAIN], prestart: null }).git;
  assert.equal(decide({ ...base, git: unreadable }).decision, "stop");
});

test("an added migration at an unusual path stops the rollback and is named", () => {
  for (const path of [
    DOMAIN.replace("/versions/", "/versions/old/"),
    DOMAIN.replace("src/wxwatch/", "src/weather/wxwatch/"),
    MAIN.replace("/versions/", "/versions/old/"),
    `"${MAIN.replace("add_table", "caf\\303\\251")}"`,
  ]) {
    const prestart = "python -m src.operations.schema_release ahead-others";
    const { git } = fakeGit({ changed: [MAIN, path], prestart });
    const result = decide({ ...base, git });
    assert.equal(result.decision, "stop", path);
    assert.ok(result.reason.includes("cannot tell which database"));
    assert.ok(result.reason.includes(path));
  }
});

test("a contract migration in another database is still reported as one", () => {
  const result = decide({
    ...base,
    git: fakeGit({ changed: [DOMAIN], marked: [DOMAIN] }).git,
  });
  assert.equal(result.decision, "stop");
  assert.deepEqual(result.contracts, [DOMAIN]);
  assert.ok(result.reason.includes("contract migration"));
});

test("a contract migration in range stops the rollback and names the file", () => {
  const result = decide({
    ...base,
    git: fakeGit({ changed: [MAIN, CONTRACT], marked: [CONTRACT] }).git,
  });
  assert.equal(result.decision, "stop");
  assert.equal(result.previousTag, "v1.16.0");
  assert.ok(result.reason.includes("contract migration"));
  assert.ok(result.reason.includes(CONTRACT));
});

test("no previous release stops the rollback", () => {
  const result = decide({
    ...base,
    failedTag: "v1.0.0",
    releases: [release("v1.0.0")],
    git: fakeGit().git,
  });
  assert.equal(result.decision, "stop");
  assert.ok(result.reason.includes("no published release precedes v1.0.0"));
});

test("a release already rolled back once is never rolled back again", () => {
  const { git, calls } = fakeGit({ changed: [MAIN] });
  const result = decide({ ...base, alreadyRolledBack: true, git });
  assert.equal(result.decision, "stop");
  assert.ok(result.reason.includes("already rolled back once"));
  assert.equal(calls.length, 0, "decided before reading any history");
});

test("a failure in any other known phase is reported, never rolled back", () => {
  for (const failedPhase of [
    "databases",
    "migrations",
    "start",
    "pull-verify",
  ]) {
    const { git, calls } = fakeGit({ changed: [MAIN] });
    const result = decide({ ...base, failedPhase, git });
    assert.equal(result.decision, "stop", failedPhase);
    assert.ok(result.reason.includes(`phase '${failedPhase}'`));
    assert.ok(result.reason.includes("no automatic rollback for this phase"));
    assert.equal(calls.length, 0);
  }
});

test("earlier releases are listed newest first", () => {
  assert.deepEqual(earlierReleases("v1.17.0", RELEASES), ["v1.16.0", "v1.9.0"]);
});

test("a newest earlier release that itself failed in production is passed over", () => {
  const releases = [release("v1.17.0"), release("v1.16.1"), release("v1.16.0")];
  // v1.16.1 never got its release image tag: production did not accept it.
  const isAccepted = (tag) => tag !== "v1.16.1";
  assert.equal(previousRelease("v1.17.0", releases, isAccepted), "v1.16.0");
  const { git, calls } = fakeGit({ changed: [MAIN] });
  const result = decide({ ...base, releases, isAccepted, git });
  assert.equal(result.decision, "rollback");
  assert.equal(result.previousTag, "v1.16.0");
  // The contract check covers everything since the release that actually ran.
  assert.ok(calls[0].includes("v1.16.0..v1.17.0"));
});

test("a contract migration since the accepted release stops, even past a failed one", () => {
  const releases = [release("v1.17.0"), release("v1.16.1"), release("v1.16.0")];
  const result = decide({
    ...base,
    releases,
    isAccepted: (tag) => tag !== "v1.16.1",
    git: fakeGit({ changed: [CONTRACT], marked: [CONTRACT] }).git,
  });
  assert.equal(result.decision, "stop");
  assert.equal(result.previousTag, "v1.16.0");
});

test("no earlier release that production accepted stops the rollback", () => {
  const { git, calls } = fakeGit({ changed: [MAIN] });
  const result = decide({ ...base, isAccepted: () => false, git });
  assert.equal(result.decision, "stop");
  assert.equal(result.previousTag, "");
  assert.ok(
    result.reason.includes("no earlier release has images production accepted")
  );
  assert.equal(calls.length, 0);
});

test("deciding without a way to check accepted releases is refused", () => {
  assert.throws(
    () => decide({ ...base, isAccepted: undefined, git: fakeGit().git }),
    IS_ACCEPTED_REQUIRED
  );
});

test("a release is accepted when its API image carries the release tag", () => {
  const [api] = imageRepositories("Marcus100", "Marcus100/grenmet");
  const docker = (args) => {
    if (args[3] === `${api.repo}:v1.16.0`) return `${digest(1)}\n`;
    throw new Error("not found");
  };
  const context = {
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    docker,
  };
  assert.equal(acceptedRelease("v1.16.0", context), true);
  assert.equal(acceptedRelease("v1.16.1", context), false);
  assert.equal(acceptedRelease("latest", context), false);
});

test("an unknown failed phase stops with an alert instead of staying silent", () => {
  for (const failedPhase of ["", undefined]) {
    const { git, calls } = fakeGit({ changed: [MAIN] });
    const result = decide({ ...base, failedPhase, git });
    assert.equal(result.decision, "stop", String(failedPhase));
    assert.ok(result.reason.includes("phase is unknown"));
    assert.ok(result.reason.includes("no automatic rollback was attempted"));
    assert.equal(calls.length, 0);
  }
});

/** A throwaway repository with real git history, tagged per release. */
function realRepository(build) {
  const root = mkdtempSync(join(tmpdir(), "rollback-decision-"));
  const git = (args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: root,
      },
    });
  const write = (path, text) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    git(["init", "-q", "-b", "main"]);
    git(["config", "commit.gpgsign", "false"]);
    git(["config", "tag.gpgsign", "false"]);
    return build({ git, write });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a migration renamed and edited to add a CONTRACT marker is a contract migration", () => {
  const OLD = "apps/api/fastapi/alembic/versions/2026-11-30_widen.py";
  const RENAMED = "apps/api/fastapi/alembic/versions/2026-12-02_widen.py";
  const body = `revision = "abc"\ndown_revision = "zzz"\n\n\ndef upgrade():\n    pass\n${"# filler line\n".repeat(20)}`;
  const contracts = realRepository(({ git, write }) => {
    write(OLD, body);
    git(["add", "."]);
    git(["commit", "-q", "-m", "previous"]);
    git(["tag", "v1.0.0"]);
    git(["mv", OLD, RENAMED]);
    write(
      RENAMED,
      `CONTRACT = {"expand_revision": "zzz", "contract_after": "2026-12-01"}\n${body}`
    );
    git(["add", "."]);
    git(["commit", "-q", "-m", "failed"]);
    git(["tag", "v1.1.0"]);
    // Git itself sees a rename here; the check must not.
    assert.ok(
      git(["diff", "--name-status", "-M", "v1.0.0..v1.1.0"]).startsWith("R")
    );
    return contractMigrations("v1.0.0", "v1.1.0", git);
  });
  assert.deepEqual(contracts, [RENAMED]);
});

test("an added expand-only migration in a real history is not a contract migration", () => {
  const contracts = realRepository(({ git, write }) => {
    write("README", "x\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "previous"]);
    git(["tag", "v1.0.0"]);
    write(MAIN, 'revision = "new"\n');
    git(["add", "."]);
    git(["commit", "-q", "-m", "failed"]);
    git(["tag", "v1.1.0"]);
    return contractMigrations("v1.0.0", "v1.1.0", git);
  });
  assert.deepEqual(contracts, []);
});

test("release digests are the images tagged with the release, and the API is required", () => {
  const repos = imageRepositories("Marcus100", "Marcus100/grenmet");
  const [api, firstWeb, secondWeb] = repos;
  const tagged = new Map([
    [`${api.repo}:v1.16.0`, digest(1)],
    [`${firstWeb.repo}:v1.16.0`, digest(2)],
  ]);
  const docker = (args) => {
    const found = tagged.get(args[3]);
    if (!found) throw new Error("not found");
    return `${found}\n`;
  };
  const context = {
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    docker,
  };
  const digests = releaseDigests("v1.16.0", context);
  assert.equal(
    digests,
    `${api.repo}@${digest(1)} ${firstWeb.repo}@${digest(2)}`
  );
  assert.ok(!digests.includes(secondWeb.repo));
  assert.throws(() => releaseDigests("v1.15.0", context), NO_API_IMAGE);
  assert.throws(() => releaseDigests("staging", context), NOT_A_TAG);
});

// A release that ran the containers of Docs, Signal and MBIA refuses to deploy unless
// their digests are in the list (core.sh, "Artifact digest is not the promoted one").
test("release digests include sites that have left the server since that release", () => {
  assert.deepEqual(
    pagesSites.map((site) => site.app),
    ["docs", "signal", "mbia"]
  );
  const docker = (args) => {
    if (args[3].endsWith(":v1.16.0")) return `${digest(3)}\n`;
    throw new Error("not found");
  };
  const digests = releaseDigests("v1.16.0", {
    owner: "Marcus100",
    repository: "Marcus100/grenmet",
    docker,
  }).split(" ");
  for (const site of pagesSites)
    assert.ok(
      digests.includes(`ghcr.io/marcus100/barrelsgd-${site.image}@${digest(3)}`)
    );
});

test("a previous release without the stale-rollback guard is not rolled back to", () => {
  const result = decide({
    ...base,
    git: fakeGit({ changed: [MAIN], guarded: false }).git,
  });
  assert.equal(result.decision, "stop");
  assert.equal(result.previousTag, "v1.16.0");
  assert.ok(result.reason.includes("predates the stale-rollback guard"));
});

test("the guard is read from the previous release's own Deploy workflow", () => {
  const { git, calls } = fakeGit();
  assert.equal(hasStaleRollbackGuard("v1.16.0", git), true);
  assert.deepEqual(calls[0], ["show", "v1.16.0:.github/workflows/deploy.yml"]);
  assert.equal(
    hasStaleRollbackGuard("v1.16.0", fakeGit({ guarded: false }).git),
    false
  );
  const missing = () => {
    throw new Error("fatal: path does not exist");
  };
  assert.equal(hasStaleRollbackGuard("v0.31", missing), false);
});

test("this branch's Deploy workflow declares the guard for both triggers", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/deploy.yml", import.meta.url),
    "utf8"
  );
  assert.equal(
    workflow.split(`\n      ${GUARD_INPUT}:\n`).length - 1,
    2,
    "workflow_call and workflow_dispatch"
  );
  assert.equal(
    hasStaleRollbackGuard("HEAD", () => workflow),
    true
  );
});
