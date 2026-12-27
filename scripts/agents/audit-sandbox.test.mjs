import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const OWN_CHECKOUT = /own checkout/u;
const STUCK_HOME = /^home: E/u;

import { testExecutor } from "./audit-executor.mjs";
import { pruneEvidence, removeInstalled } from "./audit-retention.mjs";
import { buildAuditSandboxArgs } from "./audit-sandbox.mjs";

test("test sandbox hides host homes, runtime sockets and Windows files while restoring the resolver", () => {
  const args = buildAuditSandboxArgs(["node", "--version"], {
    root: "/tmp/owned",
    cwd: "/tmp/owned/apps",
    home: "/tmp/owned/node_modules/.cache/audit-home",
    env: { HOME: "/home/host", PATH: "/usr/bin" },
    nodeRuntime: "/opt/node",
    uv: { real: "/opt/uv", path: "/usr/bin/uv" },
    resolver: "/mnt/wsl/resolv.conf",
    commonGitDir: "/tmp/common",
  });
  for (const value of [
    "--property=ProtectHome=tmpfs",
    "--property=ProtectSystem=strict",
    "--property=TemporaryFileSystem=/mnt:ro",
    "--property=TemporaryFileSystem=/run:ro",
    "--property=BindReadOnlyPaths=/mnt/wsl/resolv.conf",
    "--property=BindReadOnlyPaths=/tmp/common",
  ])
    assert.ok(args.includes(value));
  assert.ok(!args.includes("HOME=/home/host"));
  assert.ok(args.includes("-i"));
  assert.throws(
    () =>
      buildAuditSandboxArgs(["node"], {
        root: "/tmp/owned",
        home: "/tmp/elsewhere",
        env: {},
        uv: { real: "/opt/uv", path: "/bin/uv" },
      }),
    OWN_CHECKOUT
  );
});
test("backend lifecycle stays outside the sandbox while the source test command is isolated", async () => {
  const root = mkdtempSync(join(tmpdir(), "audit-executor-"));
  const calls = [];
  try {
    const execute = testExecutor(
      root,
      "/tmp/common",
      (argv, options) => {
        calls.push({ argv, options });
        if (argv[0] === "docker" && argv.includes("port"))
          return { code: 0, stdout: "127.0.0.1:34567", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
      (argv, options) =>
        buildAuditSandboxArgs(argv, {
          ...options,
          uv: { real: "/opt/uv", path: "/usr/bin/uv" },
          resolver: "/mnt/wsl/resolv.conf",
        })
    );
    const result = await execute(
      ["node", "scripts/verification/run.mjs", "backend"],
      { cwd: root, env: {}, timeout: 30_000, logPath: join(root, "test.log") }
    );
    assert.equal(result.code, 0);
    assert.ok(
      calls.some(
        (call) => call.argv[0] === "docker" && call.argv.includes("up")
      )
    );
    assert.ok(!calls.some((call) => call.argv[0] === "pnpm"));
    assert.ok(
      calls.some(
        (call) =>
          call.argv[0] === "systemd-run" &&
          call.argv.includes("pnpm") &&
          call.argv.includes("--version")
      )
    );
    for (const host of calls.filter(
      (call) => call.argv[0] === "docker" || call.argv[0] === "uv"
    )) {
      assert.equal(host.options.env.HOME, homedir());
      assert.equal(host.options.env.DOCKER_CONFIG, join(homedir(), ".docker"));
      assert.ok(
        !(host.options.env?.PATH ?? "")
          .split(":")
          .some((directory) => directory.startsWith(`${root}/`))
      );
    }
    const sandbox = calls.find(
      (call) =>
        call.argv[0] === "systemd-run" &&
        call.argv.includes("scripts/verification/backend.sh")
    );
    assert.ok(sandbox);
    for (const call of calls.filter(
      (entry) => entry.argv[0] === "docker" && entry.argv.includes("compose")
    )) {
      const config = call.argv[call.argv.indexOf("-f") + 1];
      assert.ok(config.endsWith("/scripts/verification/compose.yml"));
      assert.ok(!config.startsWith(root));
      assert.notEqual(call.options.cwd, root);
    }
    assert.ok(sandbox.argv.includes("scripts/verification/backend.sh"));
    assert.ok(
      calls.some(
        (call) => call.argv[0] === "docker" && call.argv.includes("down")
      )
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("retention removes only recognized owned evidence and preserves unfamiliar material", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-retention-"));
  const create = (name, marked) => {
    const path = join(root, name);
    mkdirSync(path);
    if (marked)
      writeFileSync(
        join(path, "owned-run.json"),
        JSON.stringify({
          owner: "grenmet-advisory-audit",
          version: 1,
          createdAt: "2020-01-01T00:00:00Z",
        })
      );
    writeFileSync(join(path, "observations.json"), "{}");
    return path;
  };
  try {
    create(
      "2020-01-01T00-00-00.000Z-12345678-1234-1234-1234-123456789012",
      true
    );
    const unrecognized = create(
      "2020-01-01T00-00-01.000Z-12345678-1234-1234-1234-123456789012",
      true
    );
    writeFileSync(join(unrecognized, "private-material.txt"), "preserve");
    create(
      "2020-01-01T00-00-02.000Z-12345678-1234-1234-1234-123456789012",
      false
    );
    assert.equal(pruneEvidence(root, Date.now()), 1);
    assert.equal(
      readFileSync(join(unrecognized, "private-material.txt"), "utf8"),
      "preserve"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installed packages go after a run, and never keep an old run past retention", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-installed-"));
  const create = (second) => {
    const path = join(
      root,
      `2020-01-01T00-00-0${second}.000Z-12345678-1234-1234-1234-123456789012`
    );
    mkdirSync(join(path, ".venv", "lib"), { recursive: true });
    mkdirSync(join(path, "home", ".cache"), { recursive: true });
    writeFileSync(join(path, ".venv", "lib", "package.py"), "");
    writeFileSync(join(path, "observations.json"), "{}");
    writeFileSync(
      join(path, "owned-run.json"),
      JSON.stringify({
        owner: "grenmet-advisory-audit",
        version: 1,
        createdAt: "2020-01-01T00:00:00Z",
      })
    );
    return path;
  };
  try {
    const cleaned = create(0);
    removeInstalled(cleaned);
    assert.deepEqual(readdirSync(cleaned).sort(), [
      "observations.json",
      "owned-run.json",
    ]);
    create(1);
    const linked = create(2);
    rmSync(join(linked, "home"), { recursive: true });
    symlinkSync(tmpdir(), join(linked, "home"));
    assert.equal(pruneEvidence(root, Date.now()), 2);
    assert.deepEqual(readdirSync(root), [basename(linked)]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retention never removes a file that appeared during the removal", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-late-"));
  const run = join(
    root,
    "2020-01-01T00-00-00.000Z-12345678-1234-1234-1234-123456789012"
  );
  const late = join(run, "late-notes.txt");
  try {
    mkdirSync(join(run, "home"), { recursive: true });
    writeFileSync(join(run, "observations.json"), "{}");
    writeFileSync(
      join(run, "owned-run.json"),
      JSON.stringify({
        owner: "grenmet-advisory-audit",
        version: 1,
        createdAt: "2020-01-01T00:00:00Z",
      })
    );
    const remove = (path, options) => {
      if (basename(path) === "home") writeFileSync(late, "keep");
      rmSync(path, options);
    };
    assert.equal(pruneEvidence(root, Date.now(), remove), 0);
    assert.deepEqual(readdirSync(run).sort(), [
      "late-notes.txt",
      "owned-run.json",
    ]);
    assert.equal(readFileSync(late, "utf8"), "keep");
    // Without the unknown file the next audit finishes the work.
    rmSync(late);
    assert.equal(pruneEvidence(root, Date.now()), 1);
    assert.deepEqual(readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a file that arrives after the last look keeps the run removable later", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-last-"));
  const run = join(
    root,
    "2020-01-01T00-00-00.000Z-12345678-1234-1234-1234-123456789012"
  );
  const late = join(run, "late-notes.txt");
  const marker = JSON.stringify({
    owner: "grenmet-advisory-audit",
    version: 1,
    createdAt: "2020-01-01T00:00:00Z",
  });
  try {
    mkdirSync(run);
    writeFileSync(join(run, "owned-run.json"), marker);
    const remove = (path, options) => {
      rmSync(path, options);
      if (basename(path) === "owned-run.json") writeFileSync(late, "keep");
    };
    assert.equal(pruneEvidence(root, Date.now(), remove), 0);
    assert.equal(readFileSync(late, "utf8"), "keep");
    assert.equal(readFileSync(join(run, "owned-run.json"), "utf8"), marker);
    // While the unknown file is there, it stays; without it the run goes.
    assert.equal(pruneEvidence(root, Date.now()), 0);
    assert.equal(readFileSync(late, "utf8"), "keep");
    rmSync(late);
    assert.equal(pruneEvidence(root, Date.now()), 1);
    assert.deepEqual(readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retention removes a run whose receipt was cut off, and no look-alike", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-cut-"));
  // Written by the real collector code, stopped before it renames the file.
  const cutOff = (run) =>
    spawnSync(
      "python3",
      [
        "-B",
        "-c",
        `import importlib.util, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("collector", sys.argv[1])
collector = importlib.util.module_from_spec(spec)
sys.modules["collector"] = collector
spec.loader.exec_module(collector)
collector.os.replace = lambda *_: os._exit(9)
collector.write_private_json(Path(sys.argv[2]), {})`,
        fileURLToPath(new URL("audit-operations.py", import.meta.url)),
        join(run, "secrets.json"),
      ],
      { encoding: "utf8" }
    );
  const create = (second) => {
    const run = join(
      root,
      `2020-01-01T00-00-0${second}.000Z-12345678-1234-1234-1234-123456789012`
    );
    mkdirSync(join(run, "home"), { recursive: true });
    writeFileSync(
      join(run, "owned-run.json"),
      JSON.stringify({
        owner: "grenmet-advisory-audit",
        version: 1,
        createdAt: "2020-01-01T00:00:00Z",
      })
    );
    return run;
  };
  try {
    const stopped = create(0);
    const done = cutOff(stopped);
    assert.equal(done.status, 9, done.stderr);
    assert.equal(readdirSync(stopped).length, 3, "a cut-off receipt is left");
    const kept = [
      ".secrets.json.bak",
      ".notes.json.abcd1234",
      "secrets.json.abcd1234",
    ].map((name, index) => {
      const run = create(index + 1);
      writeFileSync(join(run, name), "keep");
      return basename(run);
    });
    assert.equal(pruneEvidence(root, Date.now()), 1);
    assert.deepEqual(readdirSync(root).sort(), kept);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run that another audit removes meanwhile is skipped", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-race-"));
  const names = [1, 2, 3].map(
    (n) => `2020-01-01T00-00-0${n}.000Z-12345678-1234-1234-1234-123456789012`
  );
  try {
    for (const [index, name] of names.entries()) {
      mkdirSync(join(root, name, "home"), { recursive: true });
      writeFileSync(
        join(root, name, "owned-run.json"),
        JSON.stringify({
          owner: "grenmet-advisory-audit",
          version: 1,
          createdAt: `2020-01-0${index + 1}T00:00:00Z`,
        })
      );
    }
    // The newest goes first; meanwhile the next one disappears.
    const remove = (path, options) => {
      rmSync(join(root, names[1]), { recursive: true, force: true });
      rmSync(path, options);
    };
    assert.equal(pruneEvidence(root, Date.now(), remove), 2);
    assert.deepEqual(readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a folder that cannot be removed fails neither the run nor the retention", (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores folder modes");
  const root = mkdtempSync(join(tmpdir(), "audit-stuck-"));
  const run = join(
    root,
    "2020-01-01T00-00-00.000Z-12345678-1234-1234-1234-123456789012"
  );
  const stuck = join(run, "home", "stuck");
  const outside = join(root, "outside.txt");
  try {
    mkdirSync(stuck, { recursive: true });
    writeFileSync(join(stuck, "file"), "");
    writeFileSync(outside, "keep");
    chmodSync(stuck, 0o500);
    symlinkSync(outside, join(run, "cleanup.log"));
    removeInstalled(run);
    assert.equal(readFileSync(outside, "utf8"), "keep");
    rmSync(join(run, "cleanup.log"));
    removeInstalled(run);
    assert.match(readFileSync(join(run, "cleanup.log"), "utf8"), STUCK_HOME);
    writeFileSync(
      join(run, "owned-run.json"),
      JSON.stringify({
        owner: "grenmet-advisory-audit",
        version: 1,
        createdAt: "2020-01-01T00:00:00Z",
      })
    );
    mkdirSync(join(run, ".venv"));
    writeFileSync(join(run, "observations.json"), "{}");
    assert.equal(pruneEvidence(root, Date.now()), 0);
    // It stopped halfway: the marker and the evidence are still there, so the
    // next audit finishes the work once the folder can be removed.
    assert.deepEqual(readdirSync(run).sort(), [
      "cleanup.log",
      "home",
      "observations.json",
      "owned-run.json",
    ]);
    chmodSync(stuck, 0o700);
    assert.equal(pruneEvidence(root, Date.now()), 1);
    assert.equal(existsSync(run), false);
  } finally {
    if (existsSync(stuck)) chmodSync(stuck, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("pnpm uses login runtime corepack despite a hidden HOME-dependent wrapper", () => {
  const args = buildAuditSandboxArgs(["pnpm", "install", "--frozen-lockfile"], {
    root: "/tmp/owned",
    home: "/tmp/owned/home",
    env: { PATH: "/home/user/.local/bin:/usr/bin" },
    nodeRuntime: "/home/user/.nvm/versions/node/v24",
    uv: { real: "/opt/uv", path: "/usr/bin/uv" },
    resolver: "/etc/resolv.conf",
  });
  assert.deepEqual(args.slice(-4), [
    "/home/user/.nvm/versions/node/v24/bin/corepack",
    "pnpm",
    "install",
    "--frozen-lockfile",
  ]);
  assert.ok(
    args.includes(
      "PATH=/home/user/.nvm/versions/node/v24/bin:/home/user/.local/bin:/usr/bin"
    )
  );
  assert.ok(args.includes("HOME=/tmp/owned/home"));
});

import { preparePnpmShim } from "./audit-executor.mjs";

test("nested pnpm uses the disposable shim with the selected corepack and preserves arguments", () => {
  const root = mkdtempSync(join(tmpdir(), "audit-pnpm-child-"));
  try {
    const home = join(root, "home");
    mkdirSync(home);
    const corepack = join(root, "corepack's runtime");
    writeFileSync(corepack, '#!/bin/sh\nprintf "%s\\n" "$@"\n', {
      mode: 0o755,
    });
    const bin = preparePnpmShim(root, home, corepack);
    const child = spawnSync(
      join(bin, "pnpm"),
      ["run", "argument with spaces"],
      { env: { PATH: "/usr/bin:/bin", HOME: home }, encoding: "utf8" }
    );
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(child.stdout.trim().split("\n"), [
      "pnpm",
      "run",
      "argument with spaces",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
