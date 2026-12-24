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
  return {
    ...record,
    name,
    root,
    discard: values.discard,
    generate: !(values.root || values["no-generate"]),
  };
}

function git(root, ...args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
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
  if (git(plan.root, "rev-parse", "--git-dir").status !== 0) return;
  const known = git(
    plan.root,
    "rev-parse",
    "--verify",
    "--quiet",
    "origin/dev"
  );
  if (known.status !== 0) {
    throw new UsageError(
      "Run git fetch origin dev first: origin/dev is unknown."
    );
  }
  if (
    git(plan.root, "cat-file", "-e", `origin/dev:${plan.migration}`).status ===
    0
  ) {
    throw new UsageError(
      `${plan.name} is in dev, so a database may hold its records. See REMOVED_PRODUCTS in apps/api/fastapi/src/module_layers.py.`
    );
  }
  const own = [...backendFolders(plan), `apps/pwa/${plan.name}`];
  const open = git(plan.root, "status", "--porcelain", "--", ...own).stdout;
  if (open.trim() && !plan.discard) {
    throw new UsageError(
      `These are not committed and would be lost:\n${open}Commit them, or add --discard.`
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

/** Takes the product out. Returns the shared lines a person has to look at. */
export function removeProduct(plan) {
  assertRemovable(plan);
  const { files, changed } = removed(plan, plan.skipped, withoutApp(plan));
  write(plan.root, files);
  for (const path of [
    ...backendFolders(plan),
    `apps/pwa/${plan.name}`,
    plan.migration,
  ]) {
    rmSync(join(plan.root, path), { force: true, recursive: true });
  }
  return changed;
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
    const changed = removeProduct(plan);
    console.log(`Took out ${plan.title}.`);
    if (changed.length > 0) {
      console.log(
        `Edited since, so left alone. Take these out by hand, then run the generators:\n  ${changed.join("\n  ")}`
      );
    } else if (plan.generate) {
      console.log("Rebuilding generated files:");
      await generate(plan);
    }
    const left = mentions(plan);
    if (left.length > 0) {
      console.log(
        `The word "${plan.name}" is still in:\n  ${left.slice(0, 20).join("\n  ")}`
      );
    }
    if (changed.length > 0) process.exit(1);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
