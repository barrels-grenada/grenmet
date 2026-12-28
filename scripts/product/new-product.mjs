#!/usr/bin/env node
// Creates a whole small product: a backend module with its own entitlement,
// permission keys, empty database schema, two routes and tests; a phone app that
// signs in and opens the first screen; and every registration the two need.
//
// Usage:
//   node scripts/product/new-product.mjs <name> --port <port> --title "<Name>"
//     [--short "<Home-screen label>"] [--accent "#rrggbb"]
//     [--site https://<name>.barrels.gd] [--no-generate]
//
// --no-generate  write the files only; skip the install and the generators
//
// It needs what the API tests need: uv, pnpm, PostgreSQL and Redis. Start on a branch
// with nothing uncommitted, or it stops: then git can put all of it away again (see `undoSteps`).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  appFiles,
  registrations as appRegistrations,
  readOptions as readAppOptions,
  UsageError,
} from "../pwa/new-app.mjs";
import { backendFiles, backendFolders, migrationPath } from "./backend.mjs";
import { generate } from "./generate.mjs";
import { DROPPED, signedInFiles } from "./phone-app.mjs";
import { added, hostLabel, write } from "./registrations.mjs";

const API = "apps/api/fastapi";
const VERSIONS = `${API}/alembic/versions`;
// It becomes a Python package, a database schema and part of a revision id, which
// holds 32 characters.
const NAME = /^[a-z][a-z0-9]{2,17}$/u;
const REVISION = /^revision(?::[^=]+)?\s*=\s*["']([^"']+)["']/mu;
const DOWN = /^down_revision(?::[^=]+)?\s*=\s*(\([^)]*\)|[^\n]*)/mu;
const QUOTED = /["']([^"']+)["']/gu;
// What PostgreSQL reserves (pg_get_keywords, catcode R and T).
const SQL_WORDS =
  "all analyse analyze and any array asc asymmetric authorization binary both case cast check collate collation column concurrently constraint create cross default deferrable desc distinct else end except false fetch for foreign freeze from full grant group having ilike initially inner intersect into isnull join lateral leading left like limit localtime localtimestamp natural not notnull null offset only order outer overlaps placing primary references returning right select similar some symmetric table tablesample then trailing true union unique user using variadic verbose when where window with";
// The address receives sign-in codes, so it is always on our own domain.
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+barrels\.gd$/u;
// Where the addresses that already lead to an app are written down.
const DEPLOYED = [
  `${API}/src/auth/config.py`,
  "infra/docker/docker-compose.deploy.yml",
  "infra/docker/production.env",
  "infra/docker/staging.env",
];
const HOSTS = /[a-z0-9.-]+\.barrels\.gd(?![a-z0-9.-]*[a-z0-9-])/gu;
// The lists of host names in docs/ports.md. A name kept for a planned product is free.
const HOST_LIST = /^- \*\*(?!Reserved sector products)[^*]+:\*\* (.*)\.$/gmu;
const CONTROL = /\p{Cc}/u;
const DATE_LENGTH = "2027-01-01".length;
// Python keywords, SQL words and folder names that would break or confuse.
const TAKEN_WORDS = new Set(
  `and any assert async await break class continue def del elif else except finally for from global import lambda none nonlocal not pass raise return true try while with yield match case type public user users table select order group all app apps api me org admin test tests src alembic ${SQL_WORDS}`.split(
    " "
  )
);

/** Every migration as `{ path, revision, downs }`. */
export function migrations(root) {
  return globSync(`${VERSIONS}/*.py`, { cwd: root }).map((path) => {
    const source = readFileSync(join(root, path), "utf8");
    const downs = DOWN.exec(source)?.[1] ?? "";
    return {
      path,
      revision: REVISION.exec(source)?.[1],
      downs: [...downs.matchAll(QUOTED)].map((match) => match[1]),
    };
  });
}

/** The one migration nothing builds on. */
export function head(root) {
  const all = migrations(root);
  const built = new Set(all.flatMap(({ downs }) => downs));
  const heads = all.filter(({ revision }) => revision && !built.has(revision));
  if (heads.length !== 1) {
    throw new Error(
      `Expected one last migration, found ${heads.length}: ${heads.map((one) => one.path).join(", ")}`
    );
  }
  return heads[0];
}

function assertFree(plan) {
  const { name, root } = plan;
  const read = (path) => readFileSync(join(root, path), "utf8");
  if (!NAME.test(name) || TAKEN_WORDS.has(name)) {
    throw new UsageError(
      "Give the product one plain word: 3 to 18 lowercase letters and digits, such as parking."
    );
  }
  for (const path of [
    ...backendFolders(plan),
    `${API}/src/${name}.py`,
    `apps/pwa/${name}`,
  ]) {
    if (existsSync(join(root, path))) {
      throw new UsageError(`${path} already exists.`);
    }
  }
  // Git would leave the new folders out of every commit, such as "build" and "out".
  const folders = [`${API}/src/${name}/x.py`, `apps/pwa/${name}/x.ts`];
  const ignored = spawnSync("git", ["check-ignore", "--no-index", ...folders], {
    cwd: root,
  });
  if (ignored.status === 0) {
    throw new UsageError(
      `Git ignores folders named ${name}. Take another name.`
    );
  }
  const quoted = `"${name}"`;
  for (const [path, what] of [
    [`${API}/src/organisations/entitlements.py`, "an entitlement"],
    [`${API}/src/auth/apps.py`, "a sign-in app"],
    [`${API}/src/model_registry.py`, "a database schema"],
  ]) {
    if (read(path).includes(quoted)) {
      throw new UsageError(`${name} is already ${what} (${path}).`);
    }
  }
  const sources = globSync(`${API}/src/**/register.py`, { cwd: root });
  // A schema or a permission group can carry another name than its module.
  const owner = sources.find((path) => {
    const source = read(path);
    return source.includes(quoted) || source.includes(`"${name}.`);
  });
  if (owner) {
    throw new UsageError(`${name} is already used by ${owner}.`);
  }
}

/** Throws when the address already leads to something else, or its name is kept. */
function assertAddressFree({ root, site }) {
  const { host } = new URL(site);
  const read = (path) => readFileSync(join(root, path), "utf8");
  const taken = DEPLOYED.find((path) =>
    read(path).match(HOSTS)?.includes(host)
  );
  const names = [...read("docs/ports.md").matchAll(HOST_LIST)].flatMap(
    ([, list]) => list.split(", ")
  );
  if (taken || names.includes(hostLabel(site))) {
    throw new UsageError(
      `${host} is taken (${taken ?? "docs/ports.md, the lists of host names"}).`
    );
  }
}

/** Reads the command line into a checked plan. Throws UsageError on bad input. */
export function readOptions(argv, today = new Date()) {
  const plan = readAppOptions(argv.filter((flag) => flag !== "--no-generate"));
  if (!HOST.test(new URL(plan.site).host)) {
    throw new UsageError(
      "--site must be an address on barrels.gd, such as https://park.barrels.gd."
    );
  }
  if (plan.scanner) {
    throw new UsageError(
      "--scanner is not possible here yet: the new app would still forbid the camera."
    );
  }
  assertAddressFree(plan);
  if (CONTROL.test(plan.title + plan.short)) {
    throw new UsageError("--title and --short must be one line.");
  }
  assertFree(plan);
  assertNothingUncommitted(plan.root);
  const last = head(plan.root);
  const date = [
    today.toISOString().slice(0, DATE_LENGTH),
    last.path.split("/").at(-1).slice(0, DATE_LENGTH),
  ].sort()[1];
  return {
    ...plan,
    downRevision: last.revision,
    migrationDate: date,
    revision: `${plan.name}schema${date.replaceAll("-", "")}`,
    generate: !(plan.custom || argv.includes("--no-generate")),
  };
}

/** Undoing puts everything uncommitted away, so earlier work must not be among it. */
function assertNothingUncommitted(root) {
  const { status, stdout } = spawnSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: root, encoding: "utf8" }
  );
  if (status !== 0) {
    throw new UsageError(`git gives no answer in ${root}.`);
  }
  if (stdout) {
    throw new UsageError(
      `Commit or stash these first, so that the product can be undone without them:\n${stdout.trimEnd()}`
    );
  }
}

/** The row of docs/ports.md that the new app takes over, if one is reserved. */
function reservedRow(plan) {
  const ports = readFileSync(join(plan.root, "docs/ports.md"), "utf8");
  return (
    ports.split("\n").find((line) => line.startsWith(`| ${plan.port} |`)) ??
    null
  );
}

/** Writes the product. Everything is worked out before the first write. */
export function createProduct(plan) {
  const appEdits = appRegistrations(plan);
  // On top of the app's own edits: both change AGENTS.md and docs/ports.md.
  const { files: edits, skipped } = added(plan, appEdits);
  const shell = new Map(appFiles(plan));
  for (const [path, contents] of signedInFiles(plan, shell)) {
    shell.set(path, contents);
  }
  for (const path of DROPPED) shell.delete(path);
  const { name, port, title, short, accent, site, revision } = plan;
  const record = {
    name,
    port,
    title,
    short,
    accent,
    site,
    revision,
    migration: migrationPath(plan),
    reservedRow: reservedRow(plan),
    skipped,
  };
  const files = [
    ...backendFiles(plan),
    [`${API}/src/${name}/product.json`, `${JSON.stringify(record, null, 2)}\n`],
    ...[...shell].map(([path, contents]) => [
      `apps/pwa/${name}/${path}`,
      contents,
    ]),
  ];
  for (const [path, contents] of files) {
    const target = join(plan.root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  write(plan.root, edits);
  return { created: files.map(([path]) => path), changed: [...edits.keys()] };
}

/**
 * How to undo it with git. What git ignores in the new folders goes first, while the
 * app's own .gitignore still says what that is. The stash holds only the product and
 * what was changed since, because the command starts with nothing uncommitted.
 */
export function undoSteps(plan) {
  const folders = [...backendFolders(plan), `apps/pwa/${plan.name}`].join(" ");
  return `  git clean -fdX ${folders}
  git stash push --include-untracked
  node scripts/product/generate.mjs`;
}

/** What a person still has to do, in the order it is needed. */
export function handSteps(plan) {
  const { name, site } = plan;
  const setting = `${name.toUpperCase()}_APP_URL`;
  const host = hostLabel(site);
  return `Still by hand.

Before the pull request can pass (protected tests, the owner's decision):
  1. scripts/guardrails/catalogue-install.test.mjs: ${name} is not in the store yet.
  2. scripts/guardrails/app-waitlist-parity.test.mjs: ${name} is unlisted for now.

To make it a real product:
  3. Tables, routes and screens, with their tests and personal data entries.
  4. Which organisation roles hold ${name}.records.read. Until then only owners and
     admins of an organisation with the ${name} entitlement can open it.
  5. The look: docs/design/${name}.md, its line in scripts/docs/design-md.test.mjs,
     and real icons.
  6. Demo data and one browser journey.

To put it online:
  7. infra/docker/docker-compose.deploy.yml: ${setting}, and ${host} in the allowed
     return hosts.
  8. The app's address in the browser origins of staging.env and production.env, with
     tests/test_browser_app_cors.py and the return-to test of apps/web/auth.
  9. A Cloudflare Pages project and its address.`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const plan = readOptions(process.argv.slice(2));
    const { created, changed } = createProduct(plan);
    console.log(
      `Created ${plan.title}: ${created.length} new files, ${changed.length} shared files changed.`
    );
    if (plan.generate) {
      console.log("Rebuilding generated files:");
      try {
        await generate(plan, [...backendFolders(plan), migrationPath(plan)]);
      } catch (error) {
        console.error(error.message);
        console.error(
          `\nThe files are written, but not all generated ones. Repair the cause, put them away and start again:\n${undoSteps(plan)}`
        );
        process.exit(1);
      }
    }
    console.log(`\n${handSteps(plan)}`);
    console.log(
      `\nTry it: pnpm dev:pwa:${plan.name}.\n\nTo undo it before the first commit (settings files such as .env.local in the new folders are deleted, the rest is kept in the stash):\n${undoSteps(plan)}`
    );
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
