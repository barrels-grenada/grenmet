import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { REFERENCE } from "./phone-app.mjs";

// Rebuilds the files that are generated from the code, after a product was added.
// Generated files are never edited by hand (root AGENTS.md). Run by itself, it rebuilds
// them for the code as it is, such as after a product was put away again.

const execute = promisify(execFile);
const OPENAPI =
  "import json, sys; from src.main import app; sys.stdout.write(json.dumps(app.openapi(), indent=2))";
const UV = ["run", "--frozen", "--package", "fast-back"];
// The local defaults of the settings the API needs to start. openapi.json holds none
// of the secret ones. The shell's own values win.
const PLACEHOLDERS = {
  PROJECT_NAME: "Barrels Grenada",
  POSTGRES_SERVER: "localhost",
  POSTGRES_USER: "app",
  POSTGRES_PASSWORD: "changethis",
  FIRST_SUPERUSER: "admin@example.com",
  FIRST_SUPERUSER_PASSWORD: "changethis",
};

async function runCommand(
  plan,
  [command, ...args],
  { cwd = ".", env = {} } = {}
) {
  try {
    const { stdout } = await execute(command, args, {
      cwd: join(plan.root, cwd),
      env: { ...PLACEHOLDERS, ...process.env, ...env },
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const said = `${error.stdout ?? ""}\n${error.stderr ?? ""}`.trim();
    throw new Error(
      `${command} ${args.join(" ").slice(0, 120)} failed:\n${(said || error.message).slice(-4000)}`
    );
  }
}

const block = (lockfile, app) => {
  const start = lockfile.indexOf(`\n  ${app}:\n`);
  if (start < 0) return null;
  return lockfile.slice(start + 1, lockfile.indexOf("\n\n", start) + 2);
};

/**
 * The lockfile with the new app resolved exactly as the app it was copied from. A
 * plain `pnpm install` picks other optional peers for a new app and so adds a second
 * copy of `next` (scripts/guardrails/lockfile-single-next.test.mjs).
 */
export function lockedLike(lockfile, app, reference) {
  if (block(lockfile, app)) return lockfile;
  const source = block(lockfile, reference);
  if (!source) throw new Error(`pnpm-lock.yaml: no entry for ${reference}`);
  const copy = source.replace(reference, app);
  const at = lockfile.indexOf(source) + source.length;
  return lockfile.slice(0, at) + copy + lockfile.slice(at);
}

/**
 * `own` lists the product's own Python paths, while they exist. A test passes its own
 * `run` to see the commands and their order.
 */
export async function generate(plan, own = [], run = runCommand) {
  const cwd = "apps/api/fastapi";
  const app = `apps/pwa/${plan.name}`; // no name when run by itself
  const paths = own.map((path) => path.slice(cwd.length + 1));
  const step = async (label, work) => {
    await work();
    console.log(`  ${label}`);
  };
  const exists = Boolean(plan.name) && existsSync(join(plan.root, app));
  await step("dependencies and lockfile", () => {
    if (exists) {
      const path = join(plan.root, "pnpm-lock.yaml");
      const lockfile = readFileSync(path, "utf8");
      writeFileSync(path, lockedLike(lockfile, app, REFERENCE));
    }
    return run(plan, ["pnpm", "install"]);
  });
  if (paths.length > 0) {
    await step("Python layout", async () => {
      await run(plan, ["uv", ...UV, "ruff", "check", "--fix", ...paths], {
        cwd,
      });
      await run(plan, ["uv", ...UV, "ruff", "format", ...paths], { cwd });
    });
  }
  await Promise.all([
    step("openapi.json", async () => {
      const schema = await run(plan, ["uv", ...UV, "python", "-c", OPENAPI], {
        cwd,
        env: { PROJECT_NAME: "Barrels Grenada" }, // it is in the file
      });
      writeFileSync(join(plan.root, cwd, "openapi.json"), schema);
    }),
    step("permission list", () =>
      run(
        plan,
        [
          "uv",
          ...UV,
          "pytest",
          "-q",
          "tests/auth/test_permission_catalogue_snapshot.py",
        ],
        { cwd, env: { PERMISSION_CATALOGUE_UPDATE: "1" } }
      )
    ),
    step("settings reference", () =>
      run(plan, ["node", "scripts/docs/env-reference.mjs"])
    ),
  ]);
  // Both read the new openapi.json.
  await Promise.all([
    step("API client", () => run(plan, ["pnpm", "generate:api-client"])),
    step("API route list", () => run(plan, ["pnpm", "generate:api-routes"])),
  ]);
  // The apps read the built client (its dist folder), not the generated source. The
  // build only adds files, so what it made for a product that is gone is cleared first.
  await step("API client build", () => {
    rmSync(join(plan.root, "packages/api-client/dist/gen"), {
      force: true,
      recursive: true,
    });
    return run(plan, [
      "pnpm",
      "--filter",
      "@barrelsgd/api-client",
      "run",
      "build",
    ]);
  });
  if (exists) {
    await step("app layout", () =>
      run(plan, ["pnpm", "exec", "biome", "check", "--write", app])
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    await generate({ root: fileURLToPath(new URL("../..", import.meta.url)) });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
