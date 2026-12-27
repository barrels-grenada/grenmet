#!/usr/bin/env node
// Takes out a product that new-product.mjs made and that never reached dev: its
// folders, its migration and every line it added to shared files.
//
// Usage:
//   node scripts/product/remove-product.mjs <name> [--discard] [--no-generate]
//
// --discard      also delete work in the product's folders that is not committed
// --no-generate  change the files only; skip the install and the generators
//
// A product whose migration is in dev may hold records in a running database. This
// command refuses it: that removal is the REMOVED_PRODUCTS work in
// apps/api/fastapi/src/module_layers.py, which starts with what happens to the data.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { UsageError } from "../pwa/new-app.mjs";
import { backendFolders } from "./backend.mjs";
import { generate } from "./generate.mjs";
import { migrations } from "./new-product.mjs";
import { removed, write } from "./registrations.mjs";

const RECORD = (name) => `apps/api/fastapi/src/${name}/product.json`;
const NAME = /^[a-z][a-z0-9]{2,17}$/u;
const ENV_FILE = /\/\.env[^/]*$/u;
const DEV_REF = "+refs/heads/dev:refs/remotes/origin/dev";
const VERSIONS = "apps/api/fastapi/alembic/versions";
const PWA_ROW = "| `apps/pwa/<app>/AGENTS.md` |";

export function readOptions(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      discard: { type: "boolean", default: false },
      "no-generate": { type: "boolean", default: false },
      root: { type: "string" },
    },
  });
  const [name] = positionals;
  const root = values.root
    ? resolve(values.root)
    : fileURLToPath(new URL("../..", import.meta.url));
  if (!(name && NAME.test(name) && existsSync(join(root, RECORD(name))))) {
    throw new UsageError(
      "Name a product made by scripts/product/new-product.mjs that still has its product.json."
    );
  }
  const record = JSON.parse(readFileSync(join(root, RECORD(name)), "utf8"));
  // The record decides what is deleted, so it is not taken on trust.
  const known = migrations(root).some(
    ({ path, revision }) =>
      path === record.migration && revision === record.revision
  );
  if (!known) {
    throw new UsageError(
      `${RECORD(name)} names the migration ${record.migration} (${record.revision}), which is not there. Correct it first.`
    );
  }
  return {
    ...record,
    name,
    root,
    discard: values.discard,
    generate: !(values.root || values["no-generate"]),
  };
}

/** Everything that belongs to the product alone. */
function ownPaths(plan) {
  return [...backendFolders(plan), `apps/pwa/${plan.name}`, plan.migration];
}

function git(root, ...args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

/** What would be lost: work that is not committed, and settings files git ignores. */
function unsaved(plan) {
  // Untracked files are asked for by name: a person's own git settings can hide them.
  const show = ["--ignored", "--untracked-files=all"];
  const { status, stdout } = git(
    plan.root,
    ...["status", "--porcelain", ...show, "--", ...ownPaths(plan)]
  );
  if (status !== 0) {
    throw new UsageError("git could not say what is not committed.");
  }
  return stdout
    .split("\n")
    .filter((line) => line && (!line.startsWith("!!") || ENV_FILE.test(line)));
}

/** Throws unless the product can go without losing records or work. */
function assertRemovable(plan) {
  const next = migrations(plan.root).filter(({ downs }) =>
    downs.includes(plan.revision)
  );
  if (next.length > 0) {
    throw new UsageError(
      `${next[0].path} builds on the product's first migration. Take that out first.`
    );
  }
  if (git(plan.root, "rev-parse", "--git-dir").status !== 0) {
    if (!existsSync(join(plan.root, ".git"))) return;
    throw new UsageError(
      "git does not work in this folder, so it is not certain that nothing would be lost."
    );
  }
  // Only a fresh look says whether it is in dev.
  if (
    git(plan.root, "remote", "get-url", "origin").status === 0 &&
    git(plan.root, "fetch", "--quiet", "origin", DEV_REF).status !== 0
  ) {
    throw new UsageError(
      "Could not fetch origin/dev, so it is not certain that the product never reached it."
    );
  }
  if (
    git(plan.root, "rev-parse", "-q", "--verify", "origin/dev").status !== 0
  ) {
    throw new UsageError("There is no origin/dev to compare with.");
  }
  const folder = `origin/dev:apps/api/fastapi/src/${plan.name}`;
  // By revision, not file name: a migration is often dated again before it merges.
  const found = git(
    plan.root,
    ...["grep", "-qF", plan.revision, "origin/dev", "--", VERSIONS]
  );
  if (
    git(plan.root, "cat-file", "-e", folder).status === 0 ||
    found.status === 0
  ) {
    throw new UsageError(
      `${plan.name} is in dev, so a database may hold its records. See REMOVED_PRODUCTS in apps/api/fastapi/src/module_layers.py.`
    );
  }
  const open = unsaved(plan);
  if (open.length > 0 && !plan.discard) {
    throw new UsageError(
      `These are not committed and would be lost:\n${open.join("\n")}\nCommit them, or add --discard.`
    );
  }
}

/** The files new-app.mjs registers an app in, without this app. */
function withoutApp(plan) {
  const { name, port, reservedRow, root } = plan;
  const files = new Map();
  const ours = [`apps/pwa/${name}/`, `apps-pwa-${name}-`, `"dev:pwa:${name}"`];
  for (const path of [
    "package.json",
    ".devcontainer/dependency-volumes.txt",
    ".devcontainer/devcontainer.json",
    ...globSync("apps/web/*/Dockerfile", { cwd: root }),
  ]) {
    const source = readFileSync(join(root, path), "utf8");
    files.set(
      path,
      source
        .split("\n")
        .filter((line) => !ours.some((text) => line.includes(text)))
        .join("\n")
    );
  }
  const row = `| ${port} | \`@barrelsgd/pwa-${name}\``;
  files.set(
    "docs/ports.md",
    readFileSync(join(root, "docs/ports.md"), "utf8")
      .split("\n")
      .flatMap((line) => {
        if (!line.startsWith(row)) return [line];
        return reservedRow ? [reservedRow] : [];
      })
      .join("\n")
  );
  files.set(
    "AGENTS.md",
    readFileSync(join(root, "AGENTS.md"), "utf8")
      .split("\n")
      .map((line) =>
        line.startsWith(PWA_ROW)
          ? line.replace(new RegExp(`, ${name}(?=, | \\|$)`, "u"), "")
          : line
      )
      .join("\n")
  );
  return files;
}

/**
 * Takes the product out, or changes nothing at all: a shared line that somebody has
 * edited since stops it before the first write, so it can be run again.
 */
export function removeProduct(plan) {
  assertRemovable(plan);
  const { files, changed } = removed(plan, plan.skipped, withoutApp(plan));
  if (changed.length > 0) {
    throw new UsageError(
      `Nothing was removed. These lines were edited since the product was made. Put them back, or take them out by hand and add the word in brackets to "skipped" in ${RECORD(plan.name)}:\n  ${changed.join("\n  ")}`
    );
  }
  write(plan.root, files);
  for (const path of ownPaths(plan)) {
    rmSync(join(plan.root, path), { force: true, recursive: true });
  }
}

/** Tracked files that still say the name, outside the generated ones. */
function mentions(plan) {
  return git(plan.root, "grep", "--untracked", "-lwi", plan.name)
    .stdout.split("\n")
    .filter(Boolean);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const plan = readOptions(process.argv.slice(2));
    removeProduct(plan);
    console.log(`Took out ${plan.title}.`);
    console.log(
      `A local database that ran with it still names its migration, and the API will not start on it. If so: put ${plan.migration} back, run "alembic downgrade -1", and delete it again.`
    );
    if (plan.generate) {
      console.log("Rebuilding generated files:");
      try {
        await generate(plan);
      } catch (error) {
        console.error(error.message);
        console.error(
          `\n${plan.title} is out, but not all generated files are rebuilt. Repair the cause, then run "node scripts/product/generate.mjs". This command cannot run again for it.`
        );
        process.exit(1);
      }
    }
    const left = mentions(plan);
    if (left.length > 0) {
      console.log(
        `The word "${plan.name}" is still in:\n  ${left.slice(0, 20).join("\n  ")}`
      );
    }
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
