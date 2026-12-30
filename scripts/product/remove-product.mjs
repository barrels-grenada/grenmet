#!/usr/bin/env node
// Takes out a product that new-product.mjs made and that never reached dev: its
// folders, its migration and every line it added to shared files.
//
// Usage:
//   node scripts/product/remove-product.mjs <name> [--discard] [--no-generate]
//
// --discard      also delete what is only on this computer: work that is not committed,
//                and files git ignores, such as settings, notes or a local database
// --no-generate  change the files only; skip the install and the generators
//
// A product whose migration is in dev may hold records in a running database. This
// command refuses it: that removal is the REMOVED_PRODUCTS work in
// apps/api/fastapi/src/module_layers.py, which starts with what happens to the data.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { appLines, portRow, UsageError } from "../pwa/new-app.mjs";
import { backendFolders } from "./backend.mjs";
import { generate } from "./generate.mjs";
import { migrations } from "./new-product.mjs";
import { removed, write } from "./registrations.mjs";

const RECORD = (name) => `apps/api/fastapi/src/${name}/product.json`;
const NAME = /^[a-z][a-z0-9]{2,17}$/u;
// What the tools make again by themselves. Anything else git ignores stops the removal.
// macOS writes .DS_Store in any folder it shows; it holds only how the window looked.
const REBUILT =
  /^!! "?(?:apps\/pwa\/[^/]+\/(?:node_modules|\.next|out|\.turbo|coverage|next-env\.d\.ts|[^/]+\.tsbuildinfo)\/?|apps\/api\/fastapi\/.*\/__pycache__\/(?:[^/]+\.pyc)?|.*\/\.DS_Store)"?$/u;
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
  const migration = migrations(root).find(
    ({ path, revision }) =>
      path === record.migration &&
      path.endsWith(`_${name}_schema.py`) &&
      revision === record.revision
  );
  if (!migration) {
    throw new UsageError(
      `${RECORD(name)} names the migration ${record.migration} (${record.revision}), which is not there or not its own. Correct it first.`
    );
  }
  return {
    ...record,
    downRevision: migration.downs[0],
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

/** What would be lost: work that is not committed, and what git ignores. */
function unsaved(plan) {
  // Untracked files are asked for by name: a person's own git settings can hide them.
  const show = ["--ignored=matching", "--untracked-files=all"];
  const { status, stdout } = git(
    plan.root,
    ...["status", "--porcelain", ...show, "--", ...ownPaths(plan)]
  );
  if (status !== 0) {
    throw new UsageError("git could not say what is not committed.");
  }
  return stdout.split("\n").filter((line) => line && !REBUILT.test(line));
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
    throw new UsageError(
      "git does not work in this folder, so it is not certain that nothing would be lost."
    );
  }
  // Only a fresh look says whether it is in dev.
  if (git(plan.root, "fetch", "--quiet", "origin", DEV_REF).status !== 0) {
    throw new UsageError(
      "Could not fetch origin/dev, so it is not certain that the product never reached it."
    );
  }
  const folder = `origin/dev:apps/api/fastapi/src/${plan.name}`;
  // By revision, not file name: a migration is often dated again before it merges.
  const found = git(
    plan.root,
    ...["grep", "-qF", plan.revision, "origin/dev", "--", VERSIONS]
  );
  // 1 is "not found"; anything else is a failure, and then nothing is certain.
  if (found.status > 1 || found.status === null) {
    throw new UsageError("git could not search origin/dev for the migration.");
  }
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
      `These are not committed and would be lost:\n${open.join("\n")}\nCommit or move them, or add --discard.`
    );
  }
}

/**
 * The files new-app.mjs registers an app in, without this app. Only the exact lines
 * go; `changed` names the files where another line still speaks of the app.
 */
function withoutApp(plan) {
  const { name, reservedRow, root } = plan;
  const files = new Map();
  const changed = [];
  const without = (path, id, lines, ours, instead = []) => {
    const kept = readFileSync(join(root, path), "utf8")
      .split("\n")
      .flatMap((line) => (lines.includes(line) ? instead : [line]));
    if (!plan.skipped.includes(id) && kept.some((line) => ours.test(line))) {
      changed.push(`${path} (${id})`);
    }
    files.set(path, kept.join("\n"));
  };
  // Each ends where the name ends, so "trial" does not find "trial-pro".
  const app = new RegExp(
    `apps/pwa/${name}(?![a-z0-9-])|apps-pwa-${name}-(?:node_modules|next),|"dev:pwa:${name}"|@barrelsgd/pwa-${name}(?![a-z0-9-])`,
    "u"
  );
  for (const [path, lines] of appLines(plan)) {
    without(path, "app-line", lines, app);
  }
  const instead = reservedRow ? [reservedRow] : [];
  without("docs/ports.md", "port-row", [portRow(plan)], app, instead);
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
  return { files, changed };
}

/**
 * Takes the product out, or changes nothing at all: a shared line that somebody has
 * edited since stops it before the first write, so it can be run again.
 */
export function removeProduct(plan) {
  assertRemovable(plan);
  const app = withoutApp(plan);
  const { files, changed: blocks } = removed(plan, plan.skipped, app.files);
  const changed = [...app.changed, ...blocks];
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

/**
 * How a local database lets go of the product. In SQL, because the migration that
 * "alembic downgrade" needs is gone, and perhaps never was in a commit.
 */
export function databaseSteps({ downRevision, name, revision }) {
  return `A local database that ran with it still names its migration, and the API will not start on it. If yours did, run this in it. It deletes the product's records there, and stops without a change when the database is at another migration:
  DO $$ BEGIN
    UPDATE alembic_version SET version_num = '${downRevision}' WHERE version_num = '${revision}';
    IF NOT FOUND THEN RAISE EXCEPTION 'Not at ${revision}: nothing was changed'; END IF;
    DROP SCHEMA IF EXISTS ${name} CASCADE;
  END $$;`;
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
    console.log(databaseSteps(plan));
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
