import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  blockingFiles,
  judge,
  knownOutput,
  parseArgs,
  run,
  scanCache,
  scanGenerated,
} from "./worktree-sweep.mjs";

const TIP = "tip";
const COVERAGE_KEEP = /coverage\/keep\//u;

/** Fake git keyed by worktree name. */
function fakeGit(state, calls) {
  return (cwd, args) => {
    calls.push([cwd, ...args]);
    const name = cwd.split("/").pop();
    const wt =
      state[name] ??
      state[(args[2] ?? "").split("/").pop()] ??
      Object.values(state).find((w) => w.head === args[2]);
    const cmd = args.join(" ");
    if (cmd === "fetch -q origin dev") return { status: 0, stdout: "" };
    if (cmd === "rev-parse origin/dev") return { status: 0, stdout: TIP };
    if (cmd.includes("--git-common-dir"))
      return { status: 0, stdout: wt?.foreign ? "/other/.git" : "/main/.git" };
    if (cmd.startsWith("reflog"))
      return { status: 0, stdout: `${wt.head}\n${wt.created ?? "base"}` };
    if (cmd === "rev-parse HEAD") return { status: 0, stdout: wt.head };
    if (cmd.startsWith("status"))
      return { status: 0, stdout: wt.status ?? (wt.dirty ? " M file" : "") };
    if (cmd.startsWith("merge-base"))
      return { status: wt.merged ? 0 : 1, stdout: "" };
    if (cmd.startsWith("worktree remove"))
      return { status: wt.refuse ? 1 : 0, stdout: "" };
    return { status: 1, stdout: "" };
  };
}

function setup(names) {
  const base = mkdtempSync(join(tmpdir(), "sweep-"));
  const root = join(base, "wt");
  mkdirSync(root);
  for (const n of [...names, "claude-managed"]) {
    mkdirSync(join(root, n), { recursive: true });
    if (n !== "claude-managed") mkdirSync(join(root, n, ".git"));
  }
  return root;
}
const baseOf = (root) => join(root, "..");

const STATE = {
  dirty: { dirty: true, head: "a", merged: true },
  gone: { head: "b", merged: true },
  open: { head: "c", merged: false },
  fresh: { head: TIP, merged: true },
  unused: { head: "e", created: "e", merged: true },
  envfile: {
    head: "f",
    merged: true,
    status: "!! .env.local\n!! node_modules/",
  },
  generated: {
    head: "g",
    merged: true,
    status: "!! node_modules/\n!! apps/web/x/.next/",
  },
  foreign: { head: "h", merged: true, foreign: true },
  stuck: { head: "d", merged: true, refuse: true },
};

test("dry run removes nothing and says why each is kept", () => {
  const root = setup(Object.keys(STATE));
  const calls = [];
  const lines = [];
  assert.equal(
    run(["--root", root, "--repo-dir", root], {
      base: baseOf(root),
      git: fakeGit(STATE, calls),
      out: (l) => lines.push(l),
    }),
    0
  );
  assert.ok(
    lines.includes(
      "would remove gone: merged into origin/dev, no tracked changes"
    )
  );
  assert.ok(
    lines.some((l) =>
      l.startsWith("keep dirty: has changed, untracked or ignored files")
    )
  );
  assert.ok(lines.some((l) => l.startsWith("keep open: HEAD not merged")));
  assert.ok(
    lines.some((l) => l.startsWith("keep fresh: no commits of its own"))
  );
  assert.ok(
    lines.some((l) => l.startsWith("keep unused: no commits of its own"))
  );
  assert.ok(
    lines.some((l) => l.startsWith("keep envfile:") && l.includes(".env.local"))
  );
  assert.ok(
    lines.some((l) => l.startsWith("keep foreign: gitdir does not belong"))
  );
  assert.ok(!lines.some((l) => l.includes("claude-managed")));
  assert.ok(!calls.some((c) => c.includes("remove")));
});

const NO_GATE = () => null;

test("--apply quarantines only merged clean worktrees and never deletes or forces", () => {
  const root = setup(Object.keys(STATE));
  const calls = [];
  const lines = [];
  const moved = [];
  const quarantine = ({ name }) => {
    moved.push(name);
    return name === "stuck"
      ? { ok: false, why: "quarantine is on a different filesystem" }
      : { ok: true, dest: `/q/${name}` };
  };
  assert.equal(
    run(["--apply", "--root", root, "--repo-dir", root], {
      base: baseOf(root),
      git: fakeGit(STATE, calls),
      out: (l) => lines.push(l),
      gate: NO_GATE,
      quarantine,
    }),
    1
  );
  assert.deepEqual(moved.sort(), ["generated", "gone", "stuck"]);
  assert.equal(
    calls.filter((c) => c.includes("remove")).length,
    0,
    "git worktree remove is never called"
  );
  assert.ok(lines.some((l) => l.startsWith("quarantined gone: /q/gone")));
  assert.ok(
    lines.some((l) => l.startsWith("keep stuck: quarantine is on a different"))
  );
});

test("--apply without the idle gate is refused", () => {
  const root = setup(["gone"]);
  const calls = [];
  assert.equal(
    run(["--apply", "--root", root, "--repo-dir", root], {
      base: baseOf(root),
      git: fakeGit(STATE, calls),
      out: () => undefined,
      quarantine: () => assert.fail("must not quarantine"),
    }),
    2
  );
  assert.equal(calls.length, 0);
});

test("judge and parseArgs", () => {
  assert.equal(judge(fakeGit(STATE, []), "/m", "/x/gone").remove, true);
  assert.ok(parseArgs(["--bogus"]).error);
  assert.equal(parseArgs([]).apply, false);
});

test("--root outside the allowed base is refused", () => {
  const root = setup(["gone"]);
  const other = mkdtempSync(join(tmpdir(), "elsewhere-"));
  assert.equal(
    run(["--root", other, "--repo-dir", root], {
      base: root,
      git: fakeGit(STATE, []),
      out: () => undefined,
    }),
    2
  );
});

test("ignored files under a private folder block removal, even inside generated folders", () => {
  assert.deepEqual(blockingFiles("!! node_modules/\n!! .next/cache/x"), []);
  for (const path of [
    "private/notes.txt",
    "dist/private/key.txt",
    "coverage/a/private/b",
    "apps/x/private/",
  ]) {
    assert.equal(blockingFiles(`!! ${path}`).length, 1, path);
  }
});

const PROGRESS = /^progress: (\d+) of (\d+) worktrees checked$/u;

test("git status runs once per candidate, not once per worktree", () => {
  const state = {};
  const candidates = 6;
  const other = (i) =>
    i % 2 ? { head: `o${i}`, merged: false } : { head: TIP, merged: true };
  for (let i = 0; i < 340; i++) {
    const name = `wt${String(i).padStart(3, "0")}`;
    state[name] = i < candidates ? { head: `m${i}`, merged: true } : other(i);
  }
  const root = setup(Object.keys(state));
  const calls = [];
  const lines = [];
  run(["--root", root, "--repo-dir", root], {
    base: baseOf(root),
    git: fakeGit(state, calls),
    out: (l) => lines.push(l),
  });
  const statuses = calls.filter((c) => c[1] === "status");
  assert.equal(statuses.length, candidates);
  // one fetch and one origin/dev lookup for the whole run
  assert.equal(calls.filter((c) => c[1] === "fetch").length, 1);
  assert.equal(
    calls.filter((c) => c.slice(1).join(" ") === "rev-parse origin/dev").length,
    1
  );
  const progress = lines.filter((l) => PROGRESS.test(l));
  assert.equal(progress.length, Math.floor(340 / 25));
  assert.deepEqual(PROGRESS.exec(progress[0]).slice(1), ["25", "340"]);
});

test("the idle gate runs after the cheap checks and before git status", () => {
  const state = {
    busy: { head: "a", merged: true },
    unmerged: { head: "b", merged: false },
    idle: { head: "c", merged: true },
  };
  const root = setup(Object.keys(state));
  const calls = [];
  const gated = [];
  const lines = [];
  run(["--root", root, "--repo-dir", root], {
    base: baseOf(root),
    git: fakeGit(state, calls),
    out: (l) => lines.push(l),
    gate: (dir) => {
      gated.push(dir.split("/").pop());
      return dir.endsWith("busy") ? "process 1 is running inside" : null;
    },
  });
  assert.deepEqual(gated.sort(), ["busy", "idle"]);
  assert.ok(lines.includes("keep busy: active (process 1 is running inside)"));
  const statusFor = calls.filter((c) => c[1] === "status").map((c) => c[0]);
  assert.deepEqual(
    statusFor.map((d) => d.split("/").pop()),
    ["idle"]
  );
});

test("status uses directory-level ignored listing", () => {
  const calls = [];
  judge(fakeGit(STATE, calls), "/m", "/x/gone");
  const status = calls.find((c) => c[1] === "status");
  assert.ok(status.includes("--ignored=matching"));
  assert.ok(!status.includes("--ignored"));
});

test("a private or secret-like file inside dist still blocks, heavy folders are not entered", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-dist-"));
  mkdirSync(join(dir, "dist", "assets"), { recursive: true });
  mkdirSync(join(dir, "coverage", "lcov"), { recursive: true });
  mkdirSync(join(dir, "build", "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(dir, "dist", "assets", "app.js"), "x");
  writeFileSync(join(dir, "coverage", "lcov", "base.css"), "x");
  writeFileSync(join(dir, "build", "node_modules", "pkg", ".env"), "x");
  // clean small folders and a package's own .env inside node_modules pass
  assert.deepEqual(
    blockingFiles("!! dist/\n!! coverage/\n!! build/\n!! node_modules/", dir),
    []
  );
  mkdirSync(join(dir, "dist", "private"));
  assert.equal(blockingFiles("!! dist/", dir).length, 1);
  assert.deepEqual(scanGenerated(dir, "dist"), ["dist/private"]);
  mkdirSync(join(dir, "coverage", "keep"));
  writeFileSync(join(dir, "coverage", "keep", ".env.local"), "x");
  writeFileSync(join(dir, "coverage", "keep", "credentials.json"), "x");
  assert.equal(scanGenerated(dir, "coverage").length, 2);
  assert.match(blockingFiles("!! coverage/", dir)[0], COVERAGE_KEEP);
});

test("an ignored .env or key file outside a heavy folder blocks, inside one does not", () => {
  assert.equal(blockingFiles("!! dist/.env").length, 1);
  assert.equal(blockingFiles("!! dist/server.pem").length, 1);
  assert.deepEqual(blockingFiles("!! node_modules/pkg/.env"), []);
  assert.equal(blockingFiles("!! .env.production").length, 1);
  assert.equal(blockingFiles("!! tmp/").length, 1);
});

const TOO_MANY = /\(too many files\)/u;

test("a loose ignored file under build must look like build output", () => {
  assert.equal(blockingFiles("!! build/debug.log").length, 1);
  assert.equal(blockingFiles("!! dist/notes.txt").length, 1);
  assert.deepEqual(
    blockingFiles("!! build/app.js\n!! dist/types.d.ts\n!! coverage/lcov.info"),
    []
  );
});

test("key stores, SSH keys and service-account files block", () => {
  for (const name of [
    "release.jks",
    "app.keystore",
    "AuthKey_X.p8",
    "cert.p12",
    "cert.pfx",
    "id_ed25519",
    "id_rsa_work",
    "id_ed25519.pub",
    "my-service-account.json",
    "service_account-prod.json",
    "gcp-credentials.json",
  ])
    assert.equal(blockingFiles(`!! dist/${name}`).length, 1, name);
  assert.deepEqual(blockingFiles("!! dist/app.js"), []);
});

test("a folder past the walk cap keeps the worktree", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-cap-"));
  mkdirSync(join(dir, "dist"));
  for (let i = 0; i < 60_001; i++)
    writeFileSync(join(dir, "dist", `f${i}.js`), "");
  const hits = scanGenerated(dir, "dist");
  assert.equal(hits.length, 1);
  assert.match(hits[0], TOO_MANY);
  const state = {
    [dir.split("/").pop()]: { head: "z", merged: true, status: "!! dist/" },
  };
  const verdict = judge(fakeGit(state, []), "/m", dir);
  assert.equal(verdict.remove, false);
  assert.match(verdict.why, TOO_MANY);
  rmSync(dir, { recursive: true, force: true });
});

test("a folder of exactly the walk cap still passes", () => {
  const files = (count) => () =>
    Array.from({ length: count }, (_, i) => ({
      name: `f${i}.js`,
      isDirectory: () => false,
      isFile: () => true,
    }));
  assert.deepEqual(scanGenerated("/x", "dist", { list: files(60_000) }), []);
  const over = scanGenerated("/x", "dist", { list: files(60_001) });
  assert.match(over[0], TOO_MANY);
  // The same limit holds for a tool cache.
  const cache = (count) =>
    scanCache("/x", ".ruff_cache", { list: files(count) });
  assert.deepEqual(cache(60_000), []);
  assert.match(cache(60_001)[0], TOO_MANY);
});

test("the idle check is repeated right before each removal", () => {
  const state = {
    quiet: { head: "a", merged: true },
    late: { head: "b", merged: true },
  };
  const root = setup(Object.keys(state));
  const calls = [];
  const lines = [];
  run(["--apply", "--root", root, "--repo-dir", root], {
    base: baseOf(root),
    git: fakeGit(state, calls),
    out: (l) => lines.push(l),
    gate: (dir, options) =>
      options?.fresh && dir.endsWith("late")
        ? "process 9 is running inside"
        : null,
    quarantine: ({ name }) => ({ ok: true, dest: `/q/${name}` }),
  });
  assert.ok(lines.some((l) => l.startsWith("quarantined quiet")));
  assert.ok(lines.includes("keep late: active (process 9 is running inside)"));
  assert.equal(lines.filter((l) => l.startsWith("quarantined")).length, 1);
});

const BUILD_LOG = /build\/debug\.log/u;

test("a wholly ignored dist folder is walked: a csv or log inside keeps the worktree", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-whole-"));
  try {
    mkdirSync(join(dir, "dist", "assets"), { recursive: true });
    mkdirSync(join(dir, "build"));
    writeFileSync(join(dir, "dist", "assets", "app.js"), "x");
    assert.deepEqual(blockingFiles("!! dist/", dir), []);
    writeFileSync(join(dir, "dist", "export.csv"), "x");
    assert.equal(blockingFiles("!! dist/", dir).length, 1);
    writeFileSync(join(dir, "build", "debug.log"), "x");
    assert.match(blockingFiles("!! build/", dir)[0], BUILD_LOG);
    const state = {
      [dir.split("/").pop()]: { head: "z", merged: true, status: "!! dist/" },
    };
    const verdict = judge(fakeGit(state, []), "/m", dir);
    assert.equal(verdict.remove, false);
    assert.ok(verdict.why.includes("dist/export.csv"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("json and html in build output pass only for a folder a package declares", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-known-"));
  try {
    // no package: the folder name alone proves nothing
    mkdirSync(join(dir, "build"));
    writeFileSync(join(dir, "build", "report.html"), "x");
    assert.equal(blockingFiles("!! build/report.html", dir).length, 1);
    assert.equal(blockingFiles("!! build/", dir).length, 1);
    // never by name: token and service-account files block even when declared
    mkdirSync(join(dir, "pkg", "dist"), { recursive: true });
    writeFileSync(
      join(dir, "pkg", "package.json"),
      JSON.stringify({ main: "./dist/index.js" })
    );
    writeFileSync(join(dir, "pkg", "dist", "manifest.json"), "{}");
    writeFileSync(join(dir, "pkg", "dist", "index.html"), "x");
    assert.deepEqual(blockingFiles("!! pkg/dist/", dir), []);
    assert.deepEqual(blockingFiles("!! pkg/dist/manifest.json", dir), []);
    for (const name of [
      "token.json",
      "my-adminsdk-abc.json",
      "service-account.json",
    ]) {
      writeFileSync(join(dir, "pkg", "dist", name), "{}");
      assert.equal(blockingFiles(`!! pkg/dist/${name}`, dir).length, 1, name);
    }
    // a patients export is not declared build output of another folder
    mkdirSync(join(dir, "pkg", "build"));
    writeFileSync(join(dir, "pkg", "build", "patients-export.json"), "{}");
    assert.equal(
      blockingFiles("!! pkg/build/patients-export.json", dir).length,
      1
    );
    // tsconfig outDir declares a second package's output
    mkdirSync(join(dir, "lib", "out"), { recursive: true });
    writeFileSync(join(dir, "lib", "package.json"), "{}");
    writeFileSync(
      join(dir, "lib", "tsconfig.build.json"),
      '{ "compilerOptions": { "outDir": "./out" } }'
    );
    assert.equal(knownOutput(dir, "lib/out"), true);
    assert.equal(knownOutput(dir, "lib/build"), false);
    // a coverage folder is known by its report files, not its name
    mkdirSync(join(dir, "coverage"));
    writeFileSync(join(dir, "coverage", "summary.json"), "{}");
    assert.equal(blockingFiles("!! coverage/summary.json", dir).length, 1);
    writeFileSync(join(dir, "coverage", "coverage-final.json"), "{}");
    assert.equal(blockingFiles("!! coverage/summary.json", dir).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only ignored entries may pass as generated: untracked, modified or staged ones block", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-code-"));
  try {
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist", "app.js"), "x");
    assert.deepEqual(blockingFiles("!! node_modules/\n!! dist/", dir), []);
    for (const line of [
      "?? node_modules/",
      "?? node_modules/pkg/index.js",
      "?? .venv/",
      "?? .next/",
      "?? .turbo/x",
      "?? .pnpm-store/v3/x",
      "?? ms-playwright/chromium",
      " M node_modules/pkg/index.js",
      "M  dist/app.js",
      "A  build/out.js",
      "AM coverage/lcov.info",
      "R  dist/a.js -> dist/b.js",
      " D dist/app.js",
      "?? dist/",
      "?? build/x.js",
    ])
      assert.equal(blockingFiles(line, dir).length, 1, line);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worktree the quarantine keeps by policy (locked, copied) is not a failure", () => {
  const root = setup(["locked"]);
  const lines = [];
  const code = run(["--apply", "--root", root, "--repo-dir", root], {
    base: baseOf(root),
    git: fakeGit({ locked: { head: "a", merged: true } }, []),
    out: (l) => lines.push(l),
    gate: () => null,
    quarantine: () => ({ ok: false, keep: true, why: "locked worktree" }),
  });
  assert.equal(code, 0);
  assert.ok(lines.includes("keep locked: locked worktree"));
});

test("a compiled file with a secret-like name passes only beside its own source", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-compiled-"));
  const pkg = join(dir, "packages/api");
  try {
    mkdirSync(join(pkg, "src/gen"), { recursive: true });
    mkdirSync(join(pkg, "dist/gen"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ main: "./dist/index.js" })
    );
    writeFileSync(join(pkg, "src/gen/tokenSchema.ts"), "");
    for (const ext of [".js", ".js.map", ".d.ts", ".d.ts.map"])
      writeFileSync(join(pkg, `dist/gen/tokenSchema${ext}`), "");
    const line = "!! packages/api/dist/";
    assert.deepEqual(blockingFiles(line, dir), []);
    // The same file listed on its own gets the same answer.
    const loose = "!! packages/api/dist/gen/tokenSchema.js";
    assert.deepEqual(blockingFiles(loose, dir), []);
    assert.equal(
      blockingFiles("!! packages/api/dist/gen/secret.js", dir).length,
      1
    );
    // Our builds write no such file, and only TypeScript is compiled.
    writeFileSync(join(pkg, "src/gen/tokenList.js"), "");
    const foreign = ["tokenSchema.cjs", "tokenSchema.mjs", "tokenList.js"];
    for (const name of foreign) {
      const path = join(pkg, "dist/gen", name);
      writeFileSync(path, "");
      const hit = `!! packages/api/dist/gen/${name}`;
      assert.deepEqual(blockingFiles(line, dir), [hit]);
      assert.deepEqual(blockingFiles(hit, dir), [hit]);
      rmSync(path);
    }
    for (const name of ["secret.js", "tokenSchema.json", ".env", "a.pem"])
      writeFileSync(join(pkg, "dist/gen", name), "");
    assert.deepEqual(blockingFiles(line, dir).sort(), [
      "!! packages/api/dist/gen/.env",
      "!! packages/api/dist/gen/a.pem",
      "!! packages/api/dist/gen/secret.js",
      "!! packages/api/dist/gen/tokenSchema.json",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a secret-like file in a cache or hook folder blocks, a type checker's own file does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-cache-secret-"));
  const secrets = [
    "credentials.json",
    "service-account.json",
    "service-account.meta.json",
    "api-token.txt",
    "secrets.json",
  ];
  try {
    for (const folder of [".ruff_cache", ".mypy_cache", ".husky/_"]) {
      const inside = join(dir, folder, "3.14");
      mkdirSync(inside, { recursive: true });
      for (const name of secrets) {
        const path = `${folder}/3.14/${name}`;
        writeFileSync(join(dir, path), "{}");
        assert.deepEqual(blockingFiles(`!! ${folder}/`, dir), [`!! ${path}`]);
        assert.equal(blockingFiles(`!! ${path}`, dir).length, 1, path);
        rmSync(join(dir, path));
      }
      assert.deepEqual(blockingFiles(`!! ${folder}/`, dir), []);
    }
    const cached = ".mypy_cache/3.14/google/credentials";
    mkdirSync(join(dir, cached), { recursive: true });
    for (const file of [
      ".mypy_cache/3.14/secrets.meta.json",
      ".mypy_cache/3.14/tokenize.data.json",
      `${cached}/__init__.meta.ff`,
    ]) {
      writeFileSync(join(dir, file), "{}");
      assert.deepEqual(blockingFiles(`!! ${file}`, dir), [], file);
    }
    assert.deepEqual(blockingFiles("!! .mypy_cache/", dir), []);
    // The exception is the type checker's: the same name elsewhere blocks.
    writeFileSync(join(dir, ".ruff_cache/secrets.meta.json"), "{}");
    assert.equal(blockingFiles("!! .ruff_cache/", dir).length, 1);
    // A cache inside a folder with such a name is still only a cache.
    mkdirSync(join(dir, "apps/tokens/.ruff_cache"), { recursive: true });
    assert.deepEqual(blockingFiles("!! apps/tokens/.ruff_cache/", dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing with a secret-like name on its path passes, in any folder that is cleared", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-rule-"));
  const caches = [
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".hypothesis",
    ".content-collections",
    ".husky/_",
  ];
  const outputs = ["pkg/dist", "pkg/build", "pkg/coverage"];
  const blocked = (path) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), "{}");
    const top = [...caches, ...outputs].find((c) => path.startsWith(`${c}/`));
    // As one collapsed folder, as a collapsed parent folder and on its own.
    const parent = path.slice(0, path.lastIndexOf("/"));
    for (const line of [`!! ${top}/`, `!! ${parent}/`, `!! ${path}`])
      assert.equal(blockingFiles(line, dir).length, 1, line);
    rmSync(join(dir, top), { recursive: true });
  };
  try {
    mkdirSync(join(dir, "pkg"));
    writeFileSync(
      join(dir, "pkg/package.json"),
      JSON.stringify({ main: "./dist/a.js", module: "./build/a.js" })
    );
    for (const folder of [...caches, ...outputs])
      for (const path of [
        "x/credentials.json",
        "x/private-keys/production.json",
        "x/secrets/production.json",
        "x/secrets/deep/production.json",
      ])
        blocked(`${folder}/${path}`);
    // A folder that cannot be a module is not the type checker's.
    blocked(".mypy_cache/3.14/private-keys/production.meta.json");
    // Below a module named `secrets` only the type checker's own files pass.
    const own = ".mypy_cache/3.14/secrets/deep/__init__.meta.json";
    mkdirSync(join(dir, own, ".."), { recursive: true });
    writeFileSync(join(dir, own), "{}");
    for (const line of ["!! .mypy_cache/", "!! .mypy_cache/3.14/secrets/"])
      assert.deepEqual(blockingFiles(line, dir), [], line);
    assert.deepEqual(blockingFiles(`!! ${own}`, dir), []);
    // Compiled Python needs its source when its name is secret-like.
    mkdirSync(join(dir, "src/__pycache__"), { recursive: true });
    writeFileSync(join(dir, "src/__pycache__/tokens.cpython-314.pyc"), "");
    assert.equal(blockingFiles("!! src/__pycache__/", dir).length, 1);
    writeFileSync(join(dir, "src/tokens.py"), "");
    assert.deepEqual(blockingFiles("!! src/__pycache__/", dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a plain file with the name of a tool cache is somebody's own file", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-cache-file-"));
  try {
    for (const name of [
      ".mypy_cache",
      ".pytest_cache",
      ".ruff_cache",
      ".hypothesis",
      ".content-collections",
      ".husky/_",
    ])
      for (const path of [name, `apps/api/${name}`, `dist/${name}`]) {
        const line = `!! ${path}`;
        assert.deepEqual(blockingFiles(line, dir), [line]);
      }
    mkdirSync(join(dir, ".ruff_cache"));
    assert.deepEqual(blockingFiles("!! .ruff_cache/", dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a secret-like folder in build output blocks before any rule that passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-output-order-"));
  try {
    for (const output of ["dist", "coverage", "build"]) {
      const folder = `${output}/secrets`;
      mkdirSync(join(dir, folder, ".ruff_cache"), { recursive: true });
      mkdirSync(join(dir, folder, "__pycache__"));
      for (const rest of [
        ".ruff_cache/",
        ".ruff_cache/notes.txt",
        ".mypy_cache/3.14/app.meta.json",
        "__pycache__/",
        "tsconfig.tsbuildinfo",
      ]) {
        const line = `!! ${folder}/${rest}`;
        assert.deepEqual(blockingFiles(line, dir), [line]);
      }
      // The type checker's own module names still pass, and a package's folders.
      assert.deepEqual(
        blockingFiles(
          `!! ${output}/.mypy_cache/3.14/secrets/app.meta.json\n!! .mypy_cache/3.14/${output}/secrets/app.meta.json\n!! node_modules/pkg/${output}/tokens/app.js`,
          dir
        ),
        []
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("husky, Python and tool caches pass when ignored, other content in them blocks", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-caches-"));
  try {
    mkdirSync(join(dir, "src/__pycache__"), { recursive: true });
    writeFileSync(join(dir, "src/__pycache__/a.cpython-314.pyc"), "");
    mkdirSync(join(dir, ".ruff_cache"));
    const ignored = [
      "!! .husky/_/husky.sh",
      "!! .ruff_cache/",
      "!! apps/web/x/next-env.d.ts",
      "!! apps/web/x/tsconfig.tsbuildinfo",
      "!! src/__pycache__/",
    ].join("\n");
    assert.deepEqual(blockingFiles(ignored, dir), []);
    writeFileSync(join(dir, "src/__pycache__/notes.md"), "");
    assert.deepEqual(blockingFiles(ignored, dir), [
      "!! src/__pycache__/notes.md",
    ]);
    assert.equal(blockingFiles("?? .husky/_/mine.sh", dir).length, 1);
    assert.equal(blockingFiles("!! .husky/notes.md", dir).length, 1);
    assert.equal(blockingFiles("!! .husky/_/.env", dir).length, 1);
    assert.equal(blockingFiles("!! x/tsconfig.tsbuildinfo/", dir).length, 1);
    mkdirSync(join(dir, ".hypothesis/private"), { recursive: true });
    writeFileSync(join(dir, ".hypothesis/server.pem"), "");
    assert.deepEqual(blockingFiles("!! .hypothesis/", dir).sort(), [
      "!! .hypothesis/private",
      "!! .hypothesis/server.pem",
    ]);
    // A type checker names its cache files after modules such as `secrets`.
    mkdirSync(join(dir, ".mypy_cache/3.14"), { recursive: true });
    writeFileSync(join(dir, ".mypy_cache/3.14/secrets.meta.json"), "{}");
    assert.deepEqual(blockingFiles("!! .mypy_cache/", dir), []);
    // Only a tsconfig*.json declares an output folder, not its ignored cache.
    mkdirSync(join(dir, "pkg"));
    writeFileSync(join(dir, "pkg/package.json"), "{}");
    writeFileSync(
      join(dir, "pkg/tsconfig.tsbuildinfo"),
      '{"outDir":"./build"}'
    );
    assert.equal(knownOutput(dir, "pkg/build"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
